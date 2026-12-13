import { type Card, type Project, resolveCardRef } from "@boros/shared";
import picomatch from "picomatch";
import { z } from "zod";
import { fixHereMessage, widenedComment } from "../../docscope/messages";
import { Git } from "../../git";
import {
  type BugBlocks,
  type FangReport,
  Finding,
  type FollowUp,
  parseDuplicates,
} from "../../sessions/protocol";
import { checkCriteria, type ProofEntry, quickChecks, sandboxedCheckExec } from "../proof";
import {
  type BlockCause,
  findCardBranch,
  findingOfKey,
  type RecoveryPlan,
  waitDependencies,
} from "../recovery";
import type { CardRunner } from "../runner";
import {
  classifyWidening,
  grantsProtected,
  heartGrants,
  protectedGrantNote,
  protectedPatterns,
  wideningReason,
} from "../scope-widening";
import { scopeMatcher } from "../write-request";
import { baseOf, blockedNote, type Outcome } from "./support";

/** Doc drift a fang reported on its own change, refused as a follow-up and not yet told to it (BRAIN-6). */
const refusedDrift = new WeakMap<CardRunner, Map<string, Finding[]>>();

/** The kv key of the cards a card's last stop waits for, until its next run takes their work. */
const waitedKey = (project: string, card: string): string => `waited:${project}/${card}`;

/** What a fang proves and reports: its criteria map and checks, findings, bugs, and a blocked card's recovery plan. */
export class RunnerFindings {
  /**
   * What is still missing before the pull request (HEART-115): criteria the report's map does not cover with a test in
   * the tree. The heart's own lint and typecheck run later, beside the review (HEART-170): see `quickCheck`.
   */
  async proveWork(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    report: FangReport,
  ): Promise<{ missing: string[]; entries: ProofEntry[] }> {
    const map =
      report.criteria === undefined
        ? { entries: [], problems: [] }
        : await checkCriteria(new Git(worktree), card.acceptance, report.criteria);
    if (report.criteria === undefined)
      this.d.tell(
        project.slug,
        sessionId,
        "Warning: the report has no `criteria` map, so no test is checked against the acceptance criteria.",
      );
    return { missing: map.problems, entries: map.entries };
  }

  /**
   * Run lint and typecheck of the packages `changed` touches, on the commit at HEAD (HEART-115). It runs while the
   * pull request is open and under review (HEART-170), so it never delays them. Resolves with the failures; anything
   * the checks write is thrown away.
   */
  async quickCheck(
    this: CardRunner,
    project: Project,
    sessionId: string,
    worktree: string,
    changed: string[],
  ): Promise<string[]> {
    const git = new Git(worktree);
    const exec = this.d.lockfileExec ?? sandboxedCheckExec(this.d.settings.get(), worktree);
    const checks = await quickChecks(worktree, changed, exec);
    if ((await git.run("status", "--porcelain")) !== "") {
      await git.run("checkout", "--", ".");
      await git.run("clean", "-fdq");
    }
    if (checks.skipped.length > 0)
      this.d.tell(
        project.slug,
        sessionId,
        `Warning: not checked by boros (CI still is): ${checks.skipped.join("; ")}`,
      );
    return checks.failures;
  }

  /**
   * File findings (a fang report's, or a review's pre-existing ones) as cards, deduplicated against the open cards by
   * `sessionId`'s fang; resolves with the ids of the cards that track them.
   */
  async followUp(
    this: CardRunner,
    project: Project,
    card: Card,
    reported: unknown[],
    sessionId: string,
    worktree: string,
    base: string,
    blocks: BugBlocks = "none",
    /** The findings are the card's fang's own: doc drift of its change among them gets no card (BRAIN-6). */
    fromFang = true,
  ): Promise<string[]> {
    const parsed = reported.flatMap((f) => {
      const r = Finding.safeParse(f);
      return r.success ? [r.data] : [];
    });
    if (parsed.length === 0 || !this.d.followUps) return [];
    const rest = fromFang
      ? await this.refuseDocDrift(project, card, parsed, sessionId, worktree, base)
      : parsed;
    // A file that changed on main since this card's branch started may be fixed already (a retried card's branch is
    // older than main): never open a card for it.
    const wt = new Git(worktree);
    const fork = await wt.tryRun("merge-base", "HEAD", base);
    const findings: Finding[] = [];
    const stale: string[] = [];
    for (const f of rest) {
      const changed = fork.ok && !(await wt.tryRun("diff", "--quiet", fork.out, base, "--", f.path)).ok;
      if (changed) stale.push(f.path);
      else findings.push(f);
    }
    if (stale.length > 0)
      this.d.tell(
        project.slug,
        sessionId,
        `No follow-up card for ${stale.map((p) => `${p} changed on main since this card started`).join("; ")}: it may be fixed already.`,
      );
    if (findings.length === 0) return [];
    // A failure here must never stop the card that found the problem.
    const judged = await this.judgeDuplicates(project, card, findings, sessionId).catch(() => findings);
    return this.d.followUps(project, card, judged, sessionId, blocks).catch((e) => {
      this.d.tell(
        project.slug,
        sessionId,
        `Could not file the findings as cards: ${e instanceof Error ? e.message : String(e)}`,
      );
      return [];
    });
  }

  /**
   * A finding about a doc the card's own change touches gets no follow-up card (BRAIN-6): the doc is, or now joins,
   * the card's write scope, and the fang fixes it here. Resolves with the other findings.
   */
  async refuseDocDrift(
    this: CardRunner,
    project: Project,
    card: Card,
    findings: Finding[],
    sessionId: string,
    worktree: string,
    base: string,
  ): Promise<Finding[]> {
    const widened = await this.widenForDocs(project, card, worktree, base);
    const own = new Set(widened.plan.docs.map((d) => d.path));
    const inScope = scopeMatcher(widened.card);
    const { docPatterns } = this.d.settings.get().sweep;
    const isDoc = picomatch(docPatterns, { dot: true });
    const paths = findings.map((f) => f.path.replace(/^\.\//, ""));
    // A doc of the change that did not fit under the scope cap is added now; a protected one stays a finding.
    const settings = this.d.settings.get();
    const protectedOk = grantsProtected(settings.quality.approvalRisks);
    const lateDocs = classifyWidening(
      paths.filter((p) => own.has(p) && !inScope(p)),
      {
        repo: card.repo,
        protectedPatterns: protectedPatterns(settings, project.slug),
        running: [],
      },
    ).filter((p) => heartGrants(p, protectedOk));
    const late = lateDocs.map((p) => p.path);
    const note = protectedGrantNote(lateDocs);
    const now =
      late.length > 0 && this.d.widenScope
        ? await this.grantScope(
            project,
            // A protected path makes the card high risk (FIX-208).
            note.length > 0 ? { ...widened.card, risk: "high" } : widened.card,
            late,
            [...widenedComment(late, []), ...note],
          )
        : widened.card;
    const mine = scopeMatcher(now);
    const kept: Finding[] = [];
    const refused: Finding[] = [];
    findings.forEach((f, i) => {
      const path = paths[i] ?? f.path;
      if (isDoc(path) && mine(path)) refused.push({ ...f, path });
      else kept.push(f);
    });
    if (refused.length > 0) {
      const byCard = refusedDrift.get(this) ?? new Map<string, Finding[]>();
      refusedDrift.set(this, byCard.set(`${project.slug}/${card.id}`, refused));
      this.d.tell(
        project.slug,
        sessionId,
        `No follow-up card for ${refused.map((f) => f.path).join(", ")}: fix it here: the file is in your scope.`,
      );
    }
    return kept;
  }

  /** The refused doc drift the fang has not been told about yet, and forget it. */
  takeDocDrift(this: CardRunner, project: Project, card: Card): Finding[] {
    const byCard = refusedDrift.get(this);
    const key = `${project.slug}/${card.id}`;
    const refused = byCard?.get(key) ?? [];
    byCard?.delete(key);
    return refused;
  }

  /**
   * Send the fang back to fix the doc drift it reported on its own change. Resolves with its report brought up to date,
   * the one given when there was nothing to fix, or null when the card was cancelled meanwhile.
   */
  async fixDocDrift(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    base: string,
    report: FangReport,
  ): Promise<FangReport | null> {
    const refused = this.takeDocDrift(project, card);
    if (refused.length === 0 || report.status !== "done") return report;
    const next = await this.converse(project, card, sessionId, worktree, fixHereMessage(refused));
    if (!next) return null;
    await this.followUp(project, card, next.findings, sessionId, worktree, base);
    // Told once: a fang that reports the same drift again is not sent round in circles, the reviewer decides.
    this.takeDocDrift(project, card);
    if (next.status !== "done") return next;
    return {
      ...report,
      decisions: [...new Set([...report.decisions, ...next.decisions])],
      lessons: [...report.lessons, ...next.lessons],
      criteria: next.criteria ?? report.criteria,
    };
  }

  /**
   * A bug the fang reported mid-run: filed at once (deduplicated against the open cards). One that blocks this card
   * or every card parks it, keeping its work, until the cards tracking the bug end. Resolves with the message that
   * resumes the fang, or null when the card was cancelled meanwhile.
   */
  async reportBug(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    report: FangReport,
  ): Promise<string | null> {
    const blocks = report.blocks ?? "none";
    const base = await baseOf(worktree);
    const filed = await this.followUp(project, card, report.findings, sessionId, worktree, base, blocks);
    const finish = "Continue the card and finish with the boros-report block.";
    const drift = this.takeDocDrift(project, card);
    const fixHere = drift.length > 0 ? `${fixHereMessage(drift)}\n\n` : "";
    if (fixHere && filed.length === 0) return `${fixHere}${finish}`;
    if (filed.length === 0) {
      if (blocks === "none")
        return `boros filed no card for what you reported (the chat says why). ${finish}`;
      // Nothing to wait for (the file changed on the default branch, or no finding was valid): bring the branch up to
      // date, in case the fix is there already.
      return `boros filed no card for what you reported (the chat says why). ${await this.catchUp(worktree, [])} If the bug still stops you, report blocked. ${finish}`;
    }
    if (blocks === "none")
      return `${fixHere}boros filed ${filed.join(", ")} for what you reported: it runs after this card merges. ${finish}`;
    const why = `its fang found a bug that blocks ${blocks === "everything" ? "every card" : "it"}, filed as ${filed.join(", ")}`;
    const blocked = await this.park(project, card, sessionId, worktree, filed, why);
    if (!blocked) return null;
    const stuck =
      blocked.length > 0
        ? `${blockedNote(blocked)} If the bug still stops you, report blocked and say so.`
        : "";
    return `${fixHere}${await this.catchUp(worktree, filed)}${stuck} ${finish}`;
  }

  /**
   * Ask the fang that found the problems whether each one repeats an open card. It read the code, so it can tell the
   * same problem in other words; the list is read now, since cards open while it works. Without a valid answer the
   * findings go on unjudged (the heart then compares titles).
   */
  async judgeDuplicates(
    this: CardRunner,
    project: Project,
    card: Card,
    findings: Finding[],
    sessionId: string,
  ): Promise<FollowUp[]> {
    const open = (await this.d.backend.listCards(project)).filter(
      (c) => c.id !== card.id && c.status !== "done" && c.status !== "cancelled",
    );
    if (open.length === 0) return findings;
    const cards = open
      .map(
        (c) =>
          `- ${c.id} ${c.title} (${c.writeScope.join(", ") || "no write scope yet"})${c.acceptance[0] ? `: ${c.acceptance[0]}` : ""}`,
      )
      .join("\n");
    const listed = findings.map((f, i) => `${i + 1}. ${f.title} (${f.path}): ${f.detail}`).join("\n");
    const turn = await this.d.sessions.send(
      sessionId,
      [
        "Before boros files your findings as cards, check them against the cards already open in this project. A finding",
        "repeats a card when it is the same problem, however differently worded or in whichever file. Answer only with",
        "a boros-duplicates block, one entry per finding, duplicateOf null when it is new:",
        "",
        "```boros-duplicates",
        '{"findings": [{"finding": 1, "duplicateOf": "FIX-3"}, {"finding": 2, "duplicateOf": null}]}',
        "```",
        "",
        `Open cards:\n${cards}`,
        "",
        `Your findings:\n${listed}`,
      ].join("\n"),
      "heart",
    );
    const judgement = turn.isError ? null : parseDuplicates(turn.text);
    if (!judgement) return findings;
    const ids = new Set(open.map((c) => c.id));
    return findings.map((f, i) => {
      const dup = judgement.findings.find((j) => j.finding === i + 1)?.duplicateOf;
      return dup && ids.has(dup) ? { ...f, duplicateOf: dup } : f;
    });
  }

  /**
   * A blocked report that names cards to wait for does not block the card (FIX-218): they join its `dependsOn`, its
   * work is kept on its branch and it goes back to Ready, where the scheduler holds it until they are done. Named by
   * `waitFor`, and with `blocks` also by the findings, as `filed`. Null when nothing is left to wait for: the card
   * stops as any blocked one.
   */
  async waitInstead(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    report: FangReport,
    filed: string[],
  ): Promise<Outcome | null> {
    const written = [
      ...(report.waitFor ?? []).filter((id): id is string => typeof id === "string"),
      ...(report.blocks && report.blocks !== "none" ? filed : []),
    ];
    if (written.length === 0) return null;
    const cards = await this.d.backend.listCards(project);
    // A name may be an issue reference (`#12`, `repo#12`) or an old id: match by the card's own id (ADR 0035).
    const named = [
      ...new Set(
        written.map((ref) => {
          if (cards.some((c) => c.id === ref)) return ref;
          const found = resolveCardRef(cards, ref);
          return found.ok ? found.card.id : ref;
        }),
      ),
    ];
    const mine = cards.find((c) => c.id === card.id);
    if (!mine) return null;
    // A follow-up of this card runs after it only because it was found there: now it comes first.
    for (const other of cards) {
      const foundHere = this.d.db.kvGet(findingOfKey(project.slug, other.id)) === card.id;
      if (!foundHere || !named.includes(other.id) || !other.dependsOn.includes(card.id)) continue;
      if (other.status === "done" || other.status === "cancelled") continue;
      const freed = { ...other, dependsOn: other.dependsOn.filter((id) => id !== card.id) };
      await this.d.backend.updateCard(project, freed);
      other.dependsOn = freed.dependsOn;
    }
    const { add, cycles } = waitDependencies(cards, card.id, named);
    for (const cycle of cycles) {
      const dep = cycle[1] ?? "";
      const told = `wait-cycle:${project.slug}/${card.id}/${dep}`;
      if (this.d.db.kvGet(told)) continue;
      const why = `boros did not make ${card.id} wait for ${dep}: it would close a cycle ${cycle.join(" → ")}.`;
      this.d.tell(project.slug, sessionId, why);
      await this.d.backend.comment(project, mine, `### Dependency not added\n\n${why}`);
      this.d.db.kvSet(told, "1");
    }
    if (add.length === 0) return null;
    const list = add.join(", ");
    const kept = await this.keepStopped(project, card, worktree, `wip(${card.id}): waiting for ${list}`);
    const repo = project.repos.find((r) => r.name === card.repo);
    const branch = this.branchOf(project.slug, card);
    this.saveRetry(project.slug, card.id, {
      reason: `It waited for ${list}.`,
      blocked: report.summary,
      found: repo ? (await findCardBranch(new Git(repo.path), branch)).ref !== null : false,
      branch,
    });
    this.d.db.kvSet(waitedKey(project.slug, card.id), JSON.stringify(add));
    const waiting = { ...mine, dependsOn: [...mine.dependsOn, ...add] };
    await this.d.backend.updateCard(project, waiting);
    this.attempts.note(project.slug, card.id, "returned", `It waits for ${list}: ${report.summary}`);
    await this.d.setCardStatus(project, waiting, "ready");
    const comment = `### boros made this card wait\n\nIt waits for ${list}: it is back in Ready and starts by itself once ${list} ${add.length === 1 ? "is" : "are"} done.\n\n${report.summary}`;
    await this.d.backend.comment(project, waiting, [comment, kept].filter((x) => x !== "").join("\n\n"));
    this.d.tell(project.slug, sessionId, `Back to Ready: the card waits for ${list}.`);
    this.d.sessions.end(sessionId);
    this.d.notify(
      "card.handoff",
      `${card.id} waits for ${list}`,
      report.summary.slice(0, 200),
      `/p/${project.slug}/board`,
    );
    return "dropped";
  }

  /** What to tell a card's first run after it waited, with the awaited work merged in; "" when it did not wait. */
  async takeWaited(this: CardRunner, project: Project, card: Card, worktree: string): Promise<string> {
    const key = waitedKey(project.slug, card.id);
    const stored = this.d.db.kvGet(key);
    if (!stored) return "";
    const note = await this.catchUp(worktree, z.array(z.string()).parse(JSON.parse(stored)));
    this.d.db.kvSet(key, "");
    return note;
  }

  /**
   * What follows a stop for `cause` (ADR 0040): an automatic retry with backoff while the cause has attempts left,
   * otherwise the digest. Stored at once, so a pending retry survives a restart; null without a recovery store.
   */
  planRecovery(
    this: CardRunner,
    project: Project,
    card: Card,
    cause: BlockCause,
    why: string,
  ): RecoveryPlan | null {
    const store = this.d.recovery;
    if (!store) return null;
    const plan = store.plan(project.slug, card.id, cause);
    store.record(project.slug, card.id, cause, why, plan);
    return plan;
  }

  /**
   * A card stopped for files outside its write scope is retried only when every path could have been granted to a
   * fang's widening request without asking (HEART-27): inside the repository, no running card's scope, and no
   * protected path unless high risk needs no approval under `quality.approvalRisks` (FIX-208; the card then becomes
   * high risk). The scope is widened on the issue first; otherwise the card goes to the digest.
   */
  async planScopeRecovery(
    this: CardRunner,
    project: Project,
    card: Card,
    outside: string[],
    why: string,
  ): Promise<RecoveryPlan | null> {
    const store = this.d.recovery;
    if (!store) return null;
    const plan = store.plan(project.slug, card.id, "out_of_scope");
    if (plan.kind === "digest" || !this.d.widenScope) {
      const final: RecoveryPlan =
        plan.kind === "digest" ? plan : { kind: "digest", why: "this heart cannot widen a write scope" };
      store.record(project.slug, card.id, "out_of_scope", why, final);
      return final;
    }
    const settings = this.d.settings.get();
    const paths = classifyWidening(outside, {
      repo: card.repo,
      protectedPatterns: protectedPatterns(settings, project.slug),
      running: this.runningScopes(project, card),
    });
    const protectedOk = grantsProtected(settings.quality.approvalRisks);
    const kept = paths.filter((p) => !heartGrants(p, protectedOk));
    if (paths.length === 0 || kept.length > 0) {
      const final: RecoveryPlan = {
        kind: "digest",
        why: `the scope cannot be widened without asking: ${kept.map(wideningReason).join("; ") || "no path to add"}`,
      };
      store.record(project.slug, card.id, "out_of_scope", why, final);
      return final;
    }
    const list = paths.map((p) => p.path).join(", ");
    const note = protectedGrantNote(paths);
    await this.grantScope(
      project,
      // A protected path makes the card high risk (FIX-208).
      note.length > 0 ? { ...card, risk: "high" } : card,
      paths.map((p) => p.path),
      [
        "### Write scope widened (inside the repository, granted by the heart)",
        "",
        `Added: ${list}`,
        ...note,
        "",
        note.length > 0
          ? "**Why:** the card's run changed these files outside the write scope; every one is inside the repository and in no running card's scope, and the protected ones need no approval under the settings, so the card is retried with them (ADR 0040)."
          : "**Why:** the card's run changed these files outside the write scope; every one is inside the repository, matches no protected path and no running card's scope, so the card is retried with them (ADR 0040).",
      ],
    );
    store.record(project.slug, card.id, "out_of_scope", why, plan);
    return plan;
  }
}
