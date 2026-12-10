import type { Card, Project } from "@boros/shared";
import { Git } from "../../git";
import {
  type BugBlocks,
  type FangReport,
  Finding,
  type FollowUp,
  parseDuplicates,
} from "../../sessions/protocol";
import { checkCriteria, type ProofEntry, quickChecks, sandboxedCheckExec } from "../proof";
import type { BlockCause, RecoveryPlan } from "../recovery";
import type { CardRunner } from "../runner";
import { classifyWidening, isFree, protectedPatterns, wideningReason } from "../scope-widening";
import { baseOf, blockedNote } from "./support";

/** What a fang proves and reports: its criteria map and checks, findings, bugs, and a blocked card's recovery plan. */
export class RunnerFindings {
  /**
   * What is still missing before the pull request (HEART-115): criteria the report's map does not cover with a test in
   * the tree, and lint or typecheck of a touched package failing in the heart's own run. The commit being proved is
   * HEAD: anything the checks write is thrown away.
   */
  async proveWork(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    changed: string[],
    report: FangReport,
  ): Promise<{ missing: string[]; failures: string[]; entries: ProofEntry[] }> {
    const git = new Git(worktree);
    const map =
      report.criteria === undefined
        ? { entries: [], problems: [] }
        : await checkCriteria(git, card.acceptance, report.criteria);
    const exec = this.d.lockfileExec ?? sandboxedCheckExec(this.d.settings.get(), worktree);
    const checks = await quickChecks(worktree, changed, exec);
    if ((await git.run("status", "--porcelain")) !== "") {
      await git.run("checkout", "--", ".");
      await git.run("clean", "-fdq");
    }
    if (report.criteria === undefined)
      this.d.tell(
        project.slug,
        sessionId,
        "Warning: the report has no `criteria` map, so no test is checked against the acceptance criteria.",
      );
    if (checks.skipped.length > 0)
      this.d.tell(
        project.slug,
        sessionId,
        `Warning: not checked by boros before the pull request (CI still is): ${checks.skipped.join("; ")}`,
      );
    return { missing: map.problems, failures: checks.failures, entries: map.entries };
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
  ): Promise<string[]> {
    const parsed = reported.flatMap((f) => {
      const r = Finding.safeParse(f);
      return r.success ? [r.data] : [];
    });
    if (parsed.length === 0 || !this.d.followUps) return [];
    // A file that changed on main since this card's branch started may be fixed already (a retried card's branch is
    // older than main): never open a card for it.
    const wt = new Git(worktree);
    const fork = await wt.tryRun("merge-base", "HEAD", base);
    const findings: Finding[] = [];
    const stale: string[] = [];
    for (const f of parsed) {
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
    if (filed.length === 0) {
      if (blocks === "none")
        return `boros filed no card for what you reported (the chat says why). ${finish}`;
      // Nothing to wait for (the file changed on the default branch, or no finding was valid): bring the branch up to
      // date, in case the fix is there already.
      return `boros filed no card for what you reported (the chat says why). ${await this.catchUp(worktree, [])} If the bug still stops you, report blocked. ${finish}`;
    }
    if (blocks === "none")
      return `boros filed ${filed.join(", ")} for what you reported: it runs after this card merges. ${finish}`;
    const why = `its fang found a bug that blocks ${blocks === "everything" ? "every card" : "it"}, filed as ${filed.join(", ")}`;
    const blocked = await this.park(project, card, sessionId, worktree, filed, why);
    if (!blocked) return null;
    const stuck =
      blocked.length > 0
        ? `${blockedNote(blocked)} If the bug still stops you, report blocked and say so.`
        : "";
    return `${await this.catchUp(worktree, filed)}${stuck} ${finish}`;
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
   * fang's widening request without asking (HEART-27): inside the repository, no protected path, no running card's
   * scope. The scope is widened on the issue first; otherwise the card goes to the digest.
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
    const paths = classifyWidening(outside, {
      repo: card.repo,
      protectedPatterns: protectedPatterns(this.d.settings.get(), project.slug),
      running: this.runningScopes(project, card),
    });
    const kept = paths.filter((p) => !isFree(p));
    if (paths.length === 0 || kept.length > 0) {
      const final: RecoveryPlan = {
        kind: "digest",
        why: `the scope cannot be widened without asking: ${kept.map(wideningReason).join("; ") || "no path to add"}`,
      };
      store.record(project.slug, card.id, "out_of_scope", why, final);
      return final;
    }
    const list = paths.map((p) => p.path).join(", ");
    await this.grantScope(
      project,
      card,
      paths.map((p) => p.path),
      [
        "### Write scope widened (inside the repository, granted by the heart)",
        "",
        `Added: ${list}`,
        "",
        "**Why:** the card's run changed these files outside the write scope; every one is inside the repository, matches no protected path and no running card's scope, so the card is retried with them (ADR 0040).",
      ],
    );
    store.record(project.slug, card.id, "out_of_scope", why, plan);
    return plan;
  }
}
