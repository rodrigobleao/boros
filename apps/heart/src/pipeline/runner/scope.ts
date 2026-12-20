import { randomUUID } from "node:crypto";
import { join, posix } from "node:path";
import type { Card, Project } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../../db/database";
import { deniedMessage } from "../../decisions/format";
import { isAdr, isFrozenAdr } from "../../docscope/adr";
import { identifiersOfText } from "../../docscope/identifiers";
import { chewDocs, type DocPlan, widenedComment } from "../../docscope/messages";
import { addedSince, changedIdentifiers, docReferences } from "../../docscope/references";
import { Git } from "../../git";
import { SCOPE_DENIALS } from "../../judge/denials";
import type { JudgeQuestion } from "../../judge/judge";
import { LESSONS_FILE } from "../../project/lessons";
import { worktreeFolder } from "../../provisioning/worktrees";
import type { Scope } from "../../scheduler/scope";
import type { FangReport } from "../../sessions/protocol";
import { readSplit, siblingOwner } from "../replan";
import type { CardRunner } from "../runner";
import {
  classifyWidening,
  grantsProtected,
  heartGrants,
  isFree,
  protectedGrantNote,
  protectedPatterns,
  type RunningScope,
  type WideningPath,
  wideningReason,
} from "../scope-widening";
import { scopeMatcher } from "../write-request";
import {
  baseOf,
  chosenOption,
  docScopeKey,
  errorText,
  LeaseScopes,
  originalScopeKey,
  type WriteDecision,
} from "./support";

const NO_DOCS: DocPlan = { docs: [], frozenAdrs: [], inScope: [], outside: [] };

/** What became of files outside the write scope that only running cards' scopes kept from being granted. */
export type OverlapWait = { kind: "widened"; card: Card } | { kind: "stop" } | { kind: "cancelled" };

/** Per runner, the cards about to park for overlapping running cards (project/card -> the cards they wait for). */
const OVERLAP_WAITING = new WeakMap<object, Map<string, string[]>>();

function overlapWaits(runner: object): Map<string, string[]> {
  let waits = OVERLAP_WAITING.get(runner);
  if (!waits) {
    waits = new Map();
    OVERLAP_WAITING.set(runner, waits);
  }
  return waits;
}

/**
 * The cards that wait for `card` to end, directly or through other waiting cards (`waiters`: card -> the cards it
 * waits for). Such a card writes nothing until `card` ends, so its scope never keeps a file from `card`.
 */
export function waitingOn(waiters: Map<string, string[]>, card: string): Set<string> {
  const found = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const [id, waitFor] of waiters) {
      if (id === card || found.has(id)) continue;
      if (waitFor.some((w) => w === card || found.has(w))) {
        found.add(id);
        grew = true;
      }
    }
  }
  return found;
}

/** The kv key of the files a card's branch was seen to move or delete (HEART-169). */
export function restructuresKey(project: string, card: string): string {
  return `restructures:${project}/${card}`;
}

/** The files each card of a project was seen to move or delete on its branch (card id → paths). */
export function readRestructures(db: Db, project: string): Map<string, string[]> {
  const prefix = restructuresKey(project, "");
  const out = new Map<string, string[]>();
  for (const row of db.all<{ key: string; value: string }>(
    "SELECT key, value FROM kv WHERE key >= ? AND key < ?",
    prefix,
    `${prefix}\uffff`,
  )) {
    if (!row.key.startsWith(prefix)) continue;
    try {
      const parsed = z.array(z.string()).safeParse(JSON.parse(row.value));
      if (parsed.success && parsed.data.length > 0) out.set(row.key.slice(prefix.length), parsed.data);
    } catch {
      // An unreadable record names no file: the card's text still says what it moves, splits or deletes.
    }
  }
  return out;
}

/** The old paths of the files `git diff --name-status` shows renamed (R) or deleted (D). */
export function movedOrDeleted(nameStatus: string): string[] {
  const out = new Set<string>();
  for (const line of nameStatus.split("\n")) {
    const [status, from] = line.split("\t");
    if (from && status && /^[RD]/.test(status)) out.add(from);
  }
  return [...out];
}

/** Widening a card's write scope while its fang runs. */
export class RunnerScope {
  /**
   * Record the files the card's branch moves or deletes against `base` (HEART-169): the scheduler holds them for this
   * card alone until it merges, as it does the files its text says it moves, splits or deletes. Never throws.
   */
  async observeRestructures(
    this: CardRunner,
    project: Project,
    card: Card,
    worktree: string,
    base: string,
  ): Promise<string[]> {
    try {
      const git = new Git(worktree);
      const fork = await git.tryRun("merge-base", "HEAD", base);
      const diff = await git.run(
        "diff",
        "--name-status",
        "-M",
        "--diff-filter=RD",
        fork.ok ? fork.out : base,
      );
      const paths = movedOrDeleted(diff);
      const key = restructuresKey(project.slug, card.id);
      if (paths.length > 0) this.d.db.kvSet(key, JSON.stringify(paths));
      else this.d.db.run("DELETE FROM kv WHERE key = ?", key);
      return paths;
    } catch (e) {
      this.d.notify("heart.problem", `Could not read what ${card.id} moves or deletes`, errorText(e));
      return [];
    }
  }

  /**
   * Files outside the write scope that sibling pieces of the card's own split own (FIX-222): an earlier run did the
   * whole card before it was split. They are restored on the branch to the merge base's version (deleted when the
   * merge base lacks them) and committed, so the card goes on with its own piece instead of stopping. Returns the
   * files restored.
   */
  async restoreSiblingFiles(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    work: string,
    outside: string[],
  ): Promise<string[]> {
    const split = readSplit(this.d.db, project.slug, card.id);
    if (!split) return [];
    const owner = siblingOwner(split, card);
    // Work the branch held when the card was split is this piece's, never restored (boros#1299).
    const kept = new Set(split.kept ?? []);
    const owned = outside.filter((f) => owner(f) !== null && !kept.has(f));
    if (owned.length === 0) return [];
    const git = new Git(worktree);
    // `work` is the queue base of a card that waited on a queued dependency: older than the branch's real merge base
    // once that dependency merged. Files main changed since are not the card's work, so restoring them would revert
    // merged work: compare against the merge base with the default branch whenever it is newer than `work`.
    let base = await git.run("merge-base", "HEAD", work);
    const defaultBranch = await git.defaultBranch().catch(() => null);
    const mainBase = defaultBranch ? await git.tryRun("merge-base", "HEAD", `origin/${defaultBranch}`) : null;
    if (
      mainBase?.ok &&
      mainBase.out &&
      (await git.tryRun("merge-base", "--is-ancestor", mainBase.out, work)).ok === false
    )
      base = mainBase.out;
    for (const file of owned) {
      const spec = `:(literal)${file}`;
      // The branch holds main's version of it: nothing of the card's to restore.
      if ((await git.run("diff", "--name-only", base, "HEAD", "--", spec)).trim() === "") continue;
      if ((await git.tryRun("cat-file", "-e", `${base}:${file}`)).ok)
        await git.run("checkout", base, "--", spec);
      else await git.run("rm", "-q", "-f", "--ignore-unmatch", "--", spec);
    }
    const owners = [...new Set(owned.map((f) => owner(f)))].join(", ");
    await git.commitAll(`chore(${card.id}): leave ${owners}'s files to ${owners}`);
    const list = owned.join(", ");
    this.d.tell(
      project.slug,
      sessionId,
      `Restored ${list} to the merge base: they belong to ${owners}, sibling pieces of ${split.from}'s split.`,
    );
    await this.d.backend
      .comment(
        project,
        card,
        [
          "### Files of sibling pieces restored",
          "",
          `${card.id} is a piece of ${split.from}'s split. Its branch changed files its sibling pieces own (${owners}); boros restored them to the merge base's version and goes on with this piece: ${list}.`,
        ].join("\n"),
      )
      .catch((e: unknown) => this.d.notify("heart.problem", `Could not comment on ${card.id}`, errorText(e)));
    return owned;
  }

  /**
   * Files outside the write scope whose only obstacle is a running card's overlapping scope (FIX-222): the card keeps
   * its work, frees its slot and waits for those cards to end, then its scope is widened with the files and it goes on
   * (`widened`). It waits within its run, as long as some running card holds a file, also while boros updates itself
   * (a restart puts a parked card back in Ready, and its next run waits again): such a card never stops
   * `out_of_scope`, so it never reaches the digest. A card that itself waits for this one (parked, or about to) holds
   * nothing from it: two cards never wait for each other. `stop` is only for what waiting cannot solve: a file the
   * heart could not grant without asking even with no card running (outside the repository, protected), or files no
   * running card holds, whose out_of_scope stop widens the scope in its own recovery as before.
   */
  async waitForOverlap(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    outside: string[],
  ): Promise<OverlapWait> {
    if (!this.d.widenScope) return { kind: "stop" };
    const key = `${project.slug}/${card.id}`;
    const waits = overlapWaits(this);
    const waited: string[] = [];
    // The cards just waited for have ended, even while their leases are still being released.
    let ended = new Set<string>();
    for (;;) {
      const settings = this.d.settings.get();
      const classify = (running: RunningScope[]) =>
        classifyWidening(outside, {
          repo: card.repo,
          protectedPatterns: protectedPatterns(settings, project.slug),
          running,
        });
      // From here to the claim in `waits` nothing awaits: two cards that hold each other's files cannot both decide
      // to wait. Cards parked and cards about to park (park awaits before it registers the card) both count.
      const waiters = new Map<string, string[]>(
        [...waits.entries()]
          .filter(([k]) => k.startsWith(`${project.slug}/`))
          .map(([k, waitFor]) => [k.slice(project.slug.length + 1), waitFor]),
      );
      for (const p of this.parked.values()) if (p.project === project.slug) waiters.set(p.card, p.waitFor);
      const yielding = waitingOn(waiters, card.id);
      const all = this.runningScopes(project, card);
      const paths = classify(all.filter((r) => !ended.has(r.card) && !yielding.has(r.card)));
      const protectedOk = grantsProtected(settings.quality.approvalRisks);
      if (paths.length === 0 || !paths.every((p) => heartGrants({ ...p, overlaps: [] }, protectedOk)))
        return { kind: "stop" };
      const overlaps = [...new Set(paths.flatMap((p) => p.overlaps))];
      if (overlaps.length === 0) {
        const holders = [...new Set(classify(all).flatMap((p) => p.overlaps))];
        // No running card holds them, and none did: the stop's own recovery widens the scope.
        if (holders.length === 0 && waited.length === 0) return { kind: "stop" };
        const note = protectedGrantNote(paths);
        const list = paths.map((p) => p.path).join(", ");
        const why =
          waited.length > 0
            ? `it waited for ${[...new Set(waited)].join(", ")} to end`
            : `${holders.join(", ")} ${holders.length === 1 ? "waits" : "wait"} for this card to end and ${holders.length === 1 ? "writes" : "write"} nothing meanwhile`;
        const widened = await this.grantScope(
          project,
          note.length > 0 ? { ...card, risk: "high" } : card,
          paths.map((p) => p.path),
          [
            "### Write scope widened (inside the repository, granted by the heart)",
            "",
            `Added: ${list}`,
            ...note,
            "",
            `**Why:** the card's run changed these files outside the write scope while running cards' scopes held them; ${why}, and nothing else keeps them from it (FIX-222).`,
          ],
        );
        this.d.tell(project.slug, sessionId, `Widened ${card.id}'s write scope with ${list}.`);
        return { kind: "widened", card: widened };
      }
      waits.set(key, overlaps);
      const files = paths
        .filter((p) => p.overlaps.length > 0)
        .map((p) => p.path)
        .join(", ");
      const blocked = await this.park(
        project,
        card,
        sessionId,
        worktree,
        overlaps,
        `it changed ${files}, in the write scope of running card ${overlaps.join(", ")}; its scope is widened with them once ${overlaps.length === 1 ? "that card ends" : "those cards end"}`,
      ).finally(() => waits.delete(key));
      if (blocked === null) return { kind: "cancelled" };
      this.d.sessions.setState(sessionId, "waiting_user");
      waited.push(...overlaps);
      ended = new Set(overlaps);
    }
  }

  /** The other cards running in the project, with their write scopes as leased now (widenings included). */
  runningScopes(this: CardRunner, project: Project, card: Card): RunningScope[] {
    return this.d.db
      .all<{ card_id: string; scopes: string }>(
        "SELECT card_id, scopes FROM leases WHERE project = ? AND card_id != ?",
        project.slug,
        card.id,
      )
      .map((row) => {
        let scopes: Scope[];
        try {
          const parsed = LeaseScopes.safeParse(JSON.parse(row.scopes));
          // An unreadable lease is taken to cover its whole repository: a false overlap only asks the judge.
          scopes = parsed.success ? parsed.data : [{ repo: card.repo, glob: "**" }];
        } catch {
          // Not JSON: covered the same way as an unreadable lease.
          scopes = [{ repo: card.repo, glob: "**" }];
        }
        return { card: row.card_id, scopes };
      });
  }

  /** Widen the card's write scope, remembering the scope it had before its first widening. */
  async grantScope(
    this: CardRunner,
    project: Project,
    card: Card,
    paths: string[],
    comment: string[],
  ): Promise<Card> {
    if (!this.d.widenScope) return card;
    const key = originalScopeKey(project.slug, card.id);
    if (this.d.db.kvGet(key) === null) this.d.db.kvSet(key, JSON.stringify(card.writeScope));
    const widened = await this.d.widenScope(project, card, paths, comment.join("\n"));
    this.amend(project.slug, widened);
    return this.current(project, widened);
  }

  /**
   * A card that changes behaviour updates the docs that describe it (BRAIN-6): the docs mentioning the identifiers it
   * touches join its write scope, the reason on its issue. Before the fang starts (`planning`) the identifiers are
   * those the card's text names; afterwards, those its diff against `base` changes, and a new ADR may then join an
   * accepted one it touches. Protected docs and accepted ADRs are never added, nor docs past scheduler.scopeCap.
   * Never throws: a card whose docs cannot be searched runs with the scope it has.
   */
  async widenForDocs(
    this: CardRunner,
    project: Project,
    card: Card,
    worktree: string,
    base: string,
    planning = false,
  ): Promise<{ card: Card; plan: DocPlan }> {
    const current = this.current(project, card);
    if (!planning) await this.observeRestructures(project, current, worktree, base);
    try {
      const settings = this.d.settings.get();
      const identifiers = planning
        ? identifiersOfText([current.title, current.description ?? "", ...current.acceptance].join("\n"))
        : await changedIdentifiers(worktree, base);
      const found = await docReferences(worktree, base, identifiers, settings.sweep.docPatterns);
      const inScope = scopeMatcher(current);
      const unprotected = new Set(
        classifyWidening(
          found.docs.map((d) => d.path),
          {
            repo: current.repo,
            protectedPatterns: protectedPatterns(settings, project.slug),
            running: [],
          },
        )
          .filter(isFree)
          .map((p) => p.path),
      );
      const room = this.d.widenScope
        ? Math.max(0, settings.scheduler.scopeCap - current.writeScope.length)
        : 0;
      const add = found.docs
        .map((d) => d.path)
        .filter((p) => !inScope(p) && unprotected.has(p))
        .slice(0, room);
      if (!planning && this.d.widenScope && found.frozenAdrs.length > 0) {
        const folders = new Set(found.frozenAdrs.map((d) => posix.dirname(d.path)));
        const records = (await addedSince(worktree, base)).filter(
          (p) => isAdr(p) && folders.has(posix.dirname(p)) && !inScope(p) && !add.includes(p),
        );
        add.push(...records);
      }
      let widened = current;
      if (add.length > 0) {
        const key = docScopeKey(project.slug, current.id);
        this.d.db.kvSet(key, JSON.stringify([...new Set([...this.docsAdded(project, current), ...add])]));
        const mentioned = found.docs.filter((d) => add.includes(d.path)).flatMap((d) => d.identifiers);
        widened = await this.grantScope(
          project,
          current,
          add,
          widenedComment(add, [...new Set(mentioned)].sort()),
        );
      }
      const now = scopeMatcher(widened);
      return {
        card: widened,
        plan: {
          ...found,
          inScope: found.docs.filter((d) => now(d.path)),
          outside: found.docs.filter((d) => !now(d.path)),
        },
      };
    } catch (e) {
      this.d.notify("heart.problem", `Could not find the docs of ${card.id}`, errorText(e));
      return { card: current, plan: NO_DOCS };
    }
  }

  /** The docs boros added to the card's write scope. */
  docsAdded(this: CardRunner, project: Project, card: Card): string[] {
    const raw = this.d.db.kvGet(docScopeKey(project.slug, card.id));
    if (raw === null) return [];
    try {
      const parsed = z.array(z.string()).safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : [];
    } catch {
      // Not JSON: the heart wrote it, so this never happens; the docs then count as any other widening.
      return [];
    }
  }

  /**
   * The reviewer's sections on a widened or documented change: the docs to check, and the files outside the card's
   * original write scope. Empty when there is neither.
   */
  async scopeSections(
    this: CardRunner,
    project: Project,
    card: Card,
    worktree: string,
    base: string,
  ): Promise<string> {
    const docs = await this.widenForDocs(project, card, worktree, base);
    return [chewDocs(docs.plan), await this.widenedFiles(project, docs.card, worktree, base)]
      .filter((x) => x !== "")
      .join("\n\n");
  }

  /** Which of the paths are accepted ADRs on the card's default branch. */
  async acceptedAdrs(this: CardRunner, project: Project, card: Card, paths: unknown[]): Promise<Set<string>> {
    const worktree = join(this.d.worktreesDir, project.slug, worktreeFolder(card.id));
    const records = paths
      .filter((p): p is string => typeof p === "string")
      .map((p) => p.trim().replace(/^\.\//, ""))
      .filter(isAdr);
    const frozen = new Set<string>();
    if (records.length === 0) return frozen;
    const base = await baseOf(worktree);
    for (const path of records) {
      const before = await new Git(worktree).tryRun("show", `${base}:${path}`);
      if (before.ok && isFrozenAdr(before.out)) frozen.add(path);
    }
    return frozen;
  }

  /**
   * A fang asked to widen its write scope. Paths inside the repository that match no protected pattern and no
   * running card's scope are granted at once, with the fang's justification on the card's issue; so are protected
   * paths when high risk needs no approval under `quality.approvalRisks`, the card then becoming high risk (FIX-208).
   * Anything else is decided by the judge, or by the user's tap once the judge denied the card's widenings
   * SCOPE_DENIALS times.
   * Resolves with the card and the message that resumes the fang, null if the card was cancelled, or undefined when
   * the request names no path at all, or `onlyFree` is set and the heart may not grant it by itself.
   */
  async widen(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    report: FangReport,
    onlyFree = false,
  ): Promise<{ card: Card; message: string } | null | undefined> {
    if (!this.d.widenScope) return undefined;
    const settings = this.d.settings.get();
    const paths = classifyWidening(report.scope, {
      repo: card.repo,
      protectedPatterns: protectedPatterns(settings, project.slug),
      running: this.runningScopes(project, card),
      frozen: await this.acceptedAdrs(project, card, report.scope ?? []),
    });
    if (paths.length === 0) {
      if (onlyFree) return undefined;
      // A request is always answered (boros#1452): one that names no path is refused with the reason.
      this.d.tell(project.slug, sessionId, `${card.id}'s scope request names no path: refused.`);
      return {
        card,
        message:
          'Your scope request names no path: "scope" must list file paths from the repository root, as strings. Ask again with them, or finish the card within your write scope. Continue the card and finish with the boros-report block.',
      };
    }
    const why = (report.question ?? report.summary).trim();
    const list = paths.map((p) => p.path).join(", ");
    const protectedOk = grantsProtected(settings.quality.approvalRisks);
    if (paths.every((p) => heartGrants(p, protectedOk))) {
      const note = protectedGrantNote(paths);
      const widened = await this.grantScope(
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
          `**The fang's justification:** ${why}`,
        ],
      );
      this.d.tell(
        project.slug,
        sessionId,
        note.length > 0
          ? `Widened ${card.id}'s write scope with ${list}: protected, granted because high risk needs no approval; the card is now high risk.`
          : `Widened ${card.id}'s write scope with ${list}: inside the repository, no protected path, no running card's scope.`,
      );
      return {
        card: widened,
        message: `Your write scope now also includes: ${list}. Continue the card and finish with the boros-report block.`,
      };
    }
    if (onlyFree) return undefined;
    const denied = this.d.denials?.scopeDenials(project.slug, card.id) ?? 0;
    if (this.d.judge && denied < SCOPE_DENIALS) return this.judgeScope(project, card, sessionId, paths, why);
    if (this.d.judge)
      this.d.tell(
        project.slug,
        sessionId,
        `The judge denied ${denied} widenings of ${card.id}'s write scope: this one waits for your tap.`,
      );
    return this.askUserScope(project, card, sessionId, paths, why);
  }

  /** The user's tap decides a widening; paths that can never be in a write scope are refused first. */
  async askUserScope(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    paths: WideningPath[],
    why: string,
  ): Promise<{ card: Card; message: string } | null> {
    const grantable = paths.filter((p) => p.outside === null).map((p) => p.path);
    const never = paths.filter((p) => p.outside !== null).map(wideningReason);
    const refused =
      never.length > 0 ? `These paths can never be in your write scope: ${never.join("; ")}. ` : "";
    if (grantable.length === 0)
      return {
        card,
        message: `${refused}Finish the card within your write scope, or report blocked if you cannot. Continue the card and finish with the boros-report block.`,
      };
    const next = await this.askScope(project, card, sessionId, grantable, why);
    return next && refused ? { ...next, message: `${refused}${next.message}` } : next;
  }

  /**
   * The judge decides a widening the heart may not grant by itself (judgeScopeNow). A judge session the spend alarm's
   * pause holds, or one its runtime refuses for quota, waits and decides once it can run (boros#1452): the request is
   * never dropped, and the fang is told whether its answer was decided at once, during the pause, or after a wait.
   */
  async judgeScope(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    paths: WideningPath[],
    why: string,
  ): Promise<{ card: Card; message: string } | null> {
    const pause = this.d.sessions.limiter.paused();
    if (pause)
      this.d.tell(
        project.slug,
        sessionId,
        `boros's background sessions are paused (${pause.reason}) until ${pause.until}${pause.kept ? " or longer (kept)" : ""}: the judge decides ${card.id}'s scope request at once if the pause lets a card under way through, otherwise once it lifts.`,
      );
    const asked = this.clock().getTime();
    const answer = await this.judgeScopeNow(project, card, sessionId, paths, why);
    if (!answer) return answer;
    const waitedMin = Math.round((this.clock().getTime() - asked) / 60_000);
    const lifted = pause !== null && this.d.sessions.limiter.paused() === null;
    const note = pause
      ? lifted
        ? `The spend alarm had paused boros's background sessions when you asked; your scope request waited and was decided once the pause lifted${waitedMin > 0 ? ` (${waitedMin} min)` : ""}. `
        : "The spend alarm had paused boros's background sessions when you asked; your scope request was still decided during the pause. "
      : waitedMin > 0
        ? `Your scope request waited ${waitedMin} min for the judge (its quota or a paused start) and was decided then. `
        : "";
    return { ...answer, message: `${note}${answer.message}` };
  }

  /**
   * The judge's decision on a widening: grant it, hand the change to the running card whose scope it overlaps,
   * leave it to a follow-up card, or deny it.
   */
  async judgeScopeNow(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    paths: WideningPath[],
    why: string,
  ): Promise<{ card: Card; message: string } | null> {
    const judge = this.d.judge;
    const risk = this.active.get(`${project.slug}/${card.id}`)?.research?.risk ?? card.risk;
    const grantable = paths.filter((p) => p.outside === null).map((p) => p.path);
    const asked = paths.map((p) => p.path);
    const overlapping = [...new Set(paths.flatMap((p) => p.overlaps))];
    const grant =
      grantable.length > 0 ? `Grant: add ${grantable.join(", ")} to ${card.id}'s write scope` : null;
    const handTo = overlapping.map((id) => ({
      id,
      option: `Hand the change to ${id}: ${card.id} finishes without it`,
    }));
    const followUp = `Leave it to a follow-up card: ${card.id} finishes without it and reports it as a finding`;
    const options = [...(grant ? [grant] : []), ...handTo.map((h) => h.option), followUp];
    const question: JudgeQuestion = {
      id: "q",
      text: [
        `The fang of ${card.id} asks to widen its write scope with: ${asked.join(", ")}.`,
        `Its justification: ${why}`,
        "",
        "The heart did not grant it by itself:",
        ...paths.map((p) => `- ${wideningReason(p)}`),
        "",
        "Grant it, hand the change to the running card whose write scope it overlaps, leave it to a follow-up card, or deny it. A path outside the repository is never granted.",
      ].join("\n"),
      options,
      kind: "write-scope",
    };
    this.d.tell(
      project.slug,
      sessionId,
      `The judge decides ${card.id}'s request to widen its write scope with ${asked.join(", ")}.`,
    );
    const [verdict] = judge ? await judge.judge({ project, card, risk, questions: [question] }) : [];
    if (!verdict || verdict.verdict === "user" || verdict.verdict === "research") {
      this.d.tell(
        project.slug,
        sessionId,
        `The judge left this widening to you: ${verdict?.why || "no verdict"}`,
      );
      return this.askUserScope(project, card, sessionId, paths, why);
    }
    const finish = "Continue the card and finish with the boros-report block.";
    if (verdict.verdict === "deny") {
      const n = this.d.denials?.recordScopeDenial(project.slug, card.id) ?? 0;
      this.d.tell(project.slug, sessionId, `The judge denied the widening: ${verdict.why}`);
      const next =
        n >= SCOPE_DENIALS ? " Another widening you ask for on this card waits for the user's tap." : "";
      return { card, message: `${deniedMessage(verdict.why)}${next}` };
    }
    if (this.d.decisions)
      await this.d.decisions
        .recordJudged(project, card, question, verdict)
        .catch((e) =>
          this.d.tell(
            project.slug,
            sessionId,
            `The judge's decision on the widening could not be recorded: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
    const chosen = chosenOption(verdict.choice, options);
    if (grant && chosen === grant) {
      const widened = await this.grantScope(project, card, grantable, [
        "### Write scope widened (decided by the judge)",
        "",
        `Added: ${grantable.join(", ")}`,
        "",
        `**The fang's justification:** ${why}`,
        "",
        `**The judge:** ${verdict.rationale}`,
      ]);
      this.d.tell(
        project.slug,
        sessionId,
        `The judge widened ${card.id}'s write scope with ${grantable.join(", ")}.`,
      );
      const never = paths.filter((p) => p.outside !== null).map(wideningReason);
      return {
        card: widened,
        message: `boros's judge granted it: your write scope now also includes: ${grantable.join(", ")}.${never.length > 0 ? ` Never granted: ${never.join("; ")}.` : ""} ${finish}`,
      };
    }
    const hand = handTo.find((h) => h.option === chosen);
    const other = hand
      ? (this.active.get(`${project.slug}/${hand.id}`)?.card ??
        (
          await this.d.backend.listCards(project).catch((e): Card[] => {
            this.d.tell(
              project.slug,
              sessionId,
              `${hand.id} could not be read, so the change goes to a follow-up card: ${e instanceof Error ? e.message : String(e)}`,
            );
            return [];
          })
        ).find((c) => c.id === hand.id))
      : undefined;
    if (hand && other) {
      await this.d.backend
        .comment(
          project,
          other,
          [
            `### A change handed over from ${card.id}`,
            "",
            `${card.id}'s fang needed to change ${asked.join(", ")}, inside this card's write scope. The judge handed the change to this card.`,
            "",
            `**${card.id}'s justification:** ${why}`,
            "",
            `**The judge:** ${verdict.rationale}`,
          ].join("\n"),
        )
        .catch((e) =>
          this.d.tell(
            project.slug,
            sessionId,
            `The handover could not be posted on ${hand.id}: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
      this.d.tell(project.slug, sessionId, `The judge handed the change to ${hand.id}.`);
      return {
        card,
        message: `boros's judge handed this change to ${hand.id}, a running card whose write scope covers it: do not change ${asked.join(", ")}. Finish the card within your write scope without it. Why: ${verdict.rationale} ${finish}`,
      };
    }
    this.d.tell(project.slug, sessionId, "The judge left the change to a follow-up card.");
    return {
      card,
      message: `boros's judge left this change to a follow-up card: do not change ${asked.join(", ")}. Finish the card within your write scope and list the change in your report's findings, one entry per file, so it becomes a card of its own. Why: ${verdict.rationale} ${finish}`,
    };
  }

  /**
   * The files a widened card changed outside the write scope it started with, for the reviewer, who must comment on
   * each. Empty when the card was never widened or changed nothing outside it.
   */
  async widenedFiles(
    this: CardRunner,
    project: Project,
    card: Card,
    worktree: string,
    base: string,
  ): Promise<string> {
    const raw = this.d.db.kvGet(originalScopeKey(project.slug, card.id));
    if (raw === null) return "";
    let original: string[];
    try {
      const parsed = z.array(z.string()).safeParse(JSON.parse(raw));
      if (!parsed.success) return "";
      original = parsed.data;
    } catch {
      // Not JSON: the heart wrote it, so this never happens; the review simply goes without the list.
      return "";
    }
    const inOriginal = scopeMatcher({ repo: card.repo, writeScope: original });
    const docs = new Set(this.docsAdded(project, card));
    const files = (await new Git(worktree).changedFiles(base)).filter(
      (f) => !inOriginal(f) && f !== LESSONS_FILE && !docs.has(f),
    );
    if (files.length === 0) return "";
    return [
      "## Files outside the card's original write scope",
      `The write scope was widened while the card ran (original scope: ${original.join(", ") || "none"}). Your review must comment on each of these files: why the card had to change it, and whether the change belongs in this card.`,
      ...files.map((f) => `- ${f}`),
    ].join("\n");
  }

  /**
   * Ask the user, with a tap in the chat, to add paths to the card's write scope. Approved, the card's scope (and
   * issue) grows; refused or answered in the chat, it stays as it was and the fang is told why. Null if cancelled.
   */
  async askScope(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    paths: string[],
    question: string,
  ): Promise<{ card: Card; message: string } | null> {
    const id = randomUUID();
    const decided = new Promise<WriteDecision>((decide) =>
      this.scopes.set(id, { id, project: project.slug, card: card.id, paths, question, sessionId, decide }),
    );
    await this.d.setCardStatus(project, card, "needs_decision");
    this.d.sessions.setState(sessionId, "waiting_user");
    this.d.tell(
      project.slug,
      sessionId,
      `Asks to widen ${card.id}'s write scope with: ${paths.join(", ")}. Confirm or reject it in the boros chat.`,
    );
    this.d.notify(
      "card.needs_decision",
      `${card.id} asks for a wider write scope`,
      `${question}\nAdd to the write scope: ${paths.join(", ")}\nConfirm or reject.`,
      `/p/${project.slug}`,
    );
    const decision = await decided;
    if (
      (decision.kind === "reply" && /^cancel\b/i.test(decision.text.trim())) ||
      this.cancelledWhy(project, card)
    )
      return null;
    await this.d.setCardStatus(project, card, "in_progress");
    const finish = "Continue the card and finish with the boros-report block.";
    if (decision.kind === "approved" && this.d.widenScope) {
      const widened = await this.grantScope(project, card, paths, [
        "### Write scope widened (approved by the user)",
        "",
        `Added: ${paths.join(", ")}`,
        "",
        `**The fang's justification:** ${question}`,
      ]);
      return {
        card: widened,
        message: `The user approved: your write scope now also includes: ${paths.join(", ")}. ${finish}`,
      };
    }
    this.escalated.add(sessionId);
    const answered = decision.kind === "reply" ? ` The user answered: ${decision.text}.` : "";
    return {
      card,
      message:
        decision.kind === "reply"
          ? `Your write scope was not widened: only the user's tap in the boros chat widens it.${answered} Finish within your scope, or ask again with "scope" if you still need it. ${finish}`
          : `The user did not widen your write scope. Finish the card within it, or report blocked if you cannot. ${finish}`,
    };
  }
}
