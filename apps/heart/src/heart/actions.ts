import { Card, EditCardRequest, type Project, type UndoEntry } from "@boros/shared";
import { undoAction } from "../digest/undo";
import { Git } from "../git";
import type { Heart } from "../heart";
import { PREY_SLUG } from "../projects";
import { effectiveRisk } from "../scheduler/risk";
import { refuseOverCap } from "../scheduler/scope-cap";
import { type HeadAction, resolveCardRefs } from "../sessions/protocol";
import { auditNote, BACKLOG_CHANGES, describeAction, describeNewCard } from "./support";

/** The card's description with `text` added after a blank line, under the same rules as a replaced one. */
function appendedDescription(card: Card, text: string): string {
  const joined = card.description ? `${card.description}\n\n${text}` : text;
  const read = EditCardRequest.shape.description.safeParse(joined);
  if (!read.success)
    throw new Error(
      `the description of ${card.id} with the appended text is refused: ${read.error.issues.map((i) => i.message).join("; ")}`,
    );
  return joined;
}

/** Running head card actions at once (ADR 0026), their audit and undo. */
export class HeartActions {
  async executeNow(
    this: Heart,
    projectSlug: string | null,
    action: HeadAction,
    origin: string | undefined,
    assigned: Map<string, string>,
  ): Promise<void> {
    const note = (project: string | null, text: string): void => this.noteForHead(project, text, origin);
    switch (action.action) {
      // Reached by the user's tap on an offered command; one the head runs goes through handleHeadOutput.
      case "run_command": {
        note(projectSlug, await this.runForHead(projectSlug, action));
        return;
      }
      case "create_cards": {
        // A project chat may only target its own project, or the prey (milk proposals).
        const target = action.project ?? projectSlug;
        if (!target) throw new Error("cards belong to a project");
        if (target !== projectSlug && target !== PREY_SLUG)
          throw new Error(`a chat can only create cards in its own project or in ${PREY_SLUG}`);
        const project = this.projects.get(target);
        const sent = action.cards.map((c) => c.id);
        const repeated = sent.filter((id, i) => sent.indexOf(id) !== i);
        if (repeated.length > 0)
          throw new Error(
            `card id(s) repeated in one action: ${[...new Set(repeated)].join(", ")}. Give each new card its own placeholder.`,
          );
        // The heart assigns the ids: never one a card used before, nor one another chat is creating.
        const existing = await this.backend.listCards(project);
        const ids = this.cardIds.assign(
          target,
          existing.map((c) => c.id),
          sent,
        );
        const renamed = new Map(sent.map((id, i) => [id, ids[i] ?? id]));
        const refs = new Map([...assigned, ...renamed]);
        const cards = action.cards.map((c) => ({
          ...resolveCardRefs(c, refs),
          id: renamed.get(c.id) ?? c.id,
        }));
        try {
          this.refuseDeadDependencies(
            existing,
            new Map(ids.map((id) => [id, "ready" as const])),
            cards.map((c) => ({ id: c.id, dependsOn: "dependsOn" in c ? c.dependsOn : [] })),
          );
          this.refuseUnknownContracts(
            existing,
            cards.map((c) => ({
              id: c.id,
              consumes: "consumes" in c ? c.consumes : [],
              produces: "produces" in c ? c.produces : [],
            })),
          );
          // No Ready card wider than the cap (HEART-114): the head splits it before creating it.
          const over = refuseOverCap(
            cards.map((c) => ({ id: c.id, writeScope: "writeScope" in c ? c.writeScope : undefined })),
            this.d.settings.get().scheduler.scopeCap,
          );
          if (over) throw new Error(over);
        } catch (e) {
          this.cardIds.release(target, ids);
          throw e;
        }
        const created: string[] = [];
        const audited: string[] = [];
        for (const [i, c] of cards.entries()) {
          const card = this.newCard(target, c);
          const withRisk = { ...card, risk: effectiveRisk(card, target) };
          const saved = await this.backend.createCard(project, withRisk).catch((e) => {
            // The failed card may have left an issue behind, so its id stays reserved; the rest are free.
            this.cardIds.release(target, ids.slice(i + 1));
            const before = created.length > 0 ? ` Created before the failure: ${created.join(", ")}.` : "";
            throw new Error(`creating ${c.id}: ${e instanceof Error ? e.message : String(e)}.${before}`, {
              cause: e,
            });
          });
          const asked = sent[i] ?? saved.id;
          assigned.set(asked, saved.id);
          const tags = [
            asked !== saved.id ? `you sent ${asked}` : "",
            saved.issue ? `#${saved.issue.number}` : "",
            saved.backlog ? `backlog ${saved.backlog}` : "",
          ]
            .filter(Boolean)
            .join(", ");
          created.push(tags ? `${saved.id} (${tags})` : saved.id);
          if (saved.status === "ready")
            audited.push(this.audit(target, saved.id, "create_cards", describeNewCard(c), null).id);
        }
        note(
          projectSlug,
          `Created ${created.length} card(s)${target !== projectSlug ? ` in ${target}` : ""}: ${created.join(", ")}${auditNote(audited)}`,
        );
        return;
      }
      case "fetch_reference": {
        const fetched = await this.provisioner.fetchReference(action);
        this.systemMessage(projectSlug, fetched, origin);
        const headId = origin ?? this.heads.get(projectSlug ?? "");
        if (headId) {
          const turn = await this.sessions.send(headId, fetched, "heart");
          await this.handleHeadOutput(projectSlug, turn.text, headId);
        }
        return;
      }
      case "release": {
        if (!projectSlug) throw new Error("releases belong to a project");
        const project = this.projects.get(projectSlug);
        for (const repo of project.repos) {
          const git = new Git(repo.path);
          await git.run("tag", action.version);
          if ((await git.tryRun("remote", "get-url", "origin")).ok)
            await git.tryRun("push", "origin", action.version);
        }
        note(projectSlug, `Released ${action.version}.`);
        return;
      }
      case "reply_fang": {
        const project = this.ownProject(projectSlug);
        const fang = this.runner.fangOf(project.slug, action.card);
        if (!fang) throw new Error(`${action.card} is not running: there is no fang to answer`);
        this.sessionMessage(project.slug, fang, "Answer from the boros chat:");
        // A waiting fang takes it as the user's answer; a working one as steering, as from its own tab.
        if (!this.runner.deliverReply(fang, action.text))
          void this.sessions.send(fang, action.text).catch(() => {});
        const entry = this.audit(project.slug, action.card, "reply_fang", describeAction(action), null);
        note(projectSlug, `Answered ${action.card}'s fang (${entry.id} in the digest).`);
        return;
      }
      case "cancel_card": {
        const project = this.ownProject(projectSlug);
        const card = await this.unfinishedCard(project, action.card);
        const running = await this.cancelCard(project, card, action.reason);
        const entry = this.audit(project.slug, card.id, "cancel_card", describeAction(action), card);
        note(
          projectSlug,
          running
            ? `Cancelling ${card.id}: it stops at its next step; its work stays on its branch.${auditNote([entry.id])}`
            : `Cancelled ${card.id}.${auditNote([entry.id])}`,
        );
        return;
      }
      case "keep_card": {
        const project = this.ownProject(projectSlug);
        const card = await this.findCard(project, action.card);
        if (card.status !== "backlog")
          throw new Error(
            `${card.id} is ${card.status}, not in the backlog: only a backlog card is kept there`,
          );
        await this.keepCard(project, card, action.reason);
        note(projectSlug, `Kept ${card.id} in the backlog; the digest lists why.`);
        return;
      }
      case "close_card": {
        const project = this.ownProject(projectSlug);
        const { before, commit, branch } = await this.closeCard(project, action);
        const entry = this.audit(project.slug, before.id, "close_card", describeAction(action), before);
        note(
          projectSlug,
          `Closed ${before.id} as done: ${commit.slice(0, 10)} is on ${branch}.${auditNote([entry.id])}`,
        );
        return;
      }
      case "retry_card": {
        const project = this.ownProject(projectSlug);
        const before = await this.findCard(project, action.card);
        const from = action.from ?? "branch";
        const { branch, found, closed } = await this.retryCard(
          project.slug,
          action.card,
          action.reason,
          from,
        );
        const entry = this.audit(project.slug, action.card, "retry_card", describeAction(action), before);
        const where =
          from === "scratch"
            ? `restarts from scratch on a new branch ${branch}${closed.length > 0 ? ` (closed ${closed.map((n) => `#${n}`).join(", ")})` : ""}`
            : found
              ? `continues on branch ${branch}`
              : "starts from the default branch (its branch no longer exists)";
        note(projectSlug, `${action.card} is back in Ready; it ${where}.${auditNote([entry.id])}`);
        return;
      }
      case "update_card": {
        const project = this.ownProject(projectSlug);
        const card = await this.unfinishedCard(project, action.card);
        const { lane, descriptionAppend, ...rest } = action.changes;
        if (card.status === "backlog") {
          const refused = Object.keys(action.changes).filter((f) => !BACKLOG_CHANGES.has(f));
          if (refused.length > 0)
            throw new Error(
              `${card.id} is in the backlog, where ${refused.join(", ")} cannot be set: promote it with promote_card`,
            );
        } else if (lane) throw new Error(`${card.id} is ${card.status}: only a backlog card has a lane`);
        const updated = Card.parse({
          ...card,
          ...rest,
          ...(descriptionAppend ? { description: appendedDescription(card, descriptionAppend) } : {}),
          ...(lane ? { backlog: lane } : {}),
        });
        const all = await this.cards(project);
        if (action.changes.dependsOn) this.refuseDeadDependencies(all, new Map(), [updated]);
        if (action.changes.consumes) this.refuseUnknownContracts(all, [updated]);
        await this.backend.updateCard(project, updated);
        this.cacheCard(project.slug, updated);
        this.runner.amend(project.slug, updated);
        const changed = Object.keys(action.changes).join(", ");
        await this.backend.comment(
          project,
          updated,
          `### boros updated this card\n\nChanged: ${changed}.\n\n${action.reason}`,
        );
        this.hub.publish(
          { type: "card.updated", project: project.slug, cardId: updated.id, status: updated.status },
          project.slug,
        );
        const entry = this.audit(project.slug, updated.id, "update_card", describeAction(action), card);
        note(projectSlug, `Updated ${updated.id} (${changed}).${auditNote([entry.id])}`);
        return;
      }
      case "promote_card": {
        const project = this.ownProject(projectSlug);
        const card = await this.findCard(project, action.card);
        if (card.status !== "backlog")
          throw new Error(`${card.id} is ${card.status}, not in the backlog: change it with update_card`);
        const promoted = Card.parse({ ...card, ...action.fields, status: "ready", backlog: undefined });
        const all = await this.cards(project);
        this.refuseDeadDependencies(all, new Map(), [promoted]);
        this.refuseUnknownContracts(all, [promoted]);
        const over = refuseOverCap([promoted], this.d.settings.get().scheduler.scopeCap);
        if (over) throw new Error(over);
        const ready = { ...promoted, risk: effectiveRisk(promoted, project.slug) };
        await this.backend.updateCard(project, ready);
        this.cacheCard(project.slug, ready);
        await this.backend.comment(
          project,
          ready,
          `### boros promoted this card from the ${card.backlog ?? "near-term"} backlog to Ready`,
        );
        this.hub.publish(
          { type: "card.updated", project: project.slug, cardId: ready.id, status: ready.status },
          project.slug,
        );
        const entry = this.audit(project.slug, ready.id, "promote_card", describeAction(action), card);
        note(projectSlug, `Promoted ${ready.id} to Ready (risk ${ready.risk}).${auditNote([entry.id])}`);
        return;
      }
      case "adopt_items": {
        const project = this.ownProject(projectSlug);
        this.adopt.validate(project, action.repo, action.items);
        note(projectSlug, `Adopting ${action.items.join(", ")}: the heart copies them in one pull request.`);
        const run: Promise<void> = this.adopt
          .adopt(project, action.repo, action.items)
          .then((r) => {
            const left = r.skipped.length > 0 ? ` Left out: ${r.skipped.join("; ")}.` : "";
            const how = {
              merged: `merged (${r.pr})`,
              nothing_to_adopt: "nothing to adopt",
              review_changes: `the review asked for changes (${r.pr}); adapting them needs a card`,
              ci_failed: `CI failed (${r.pr})`,
              conflict: `the branch conflicts with the default branch (${r.pr})`,
            }[r.outcome];
            note(projectSlug, `${r.card}: ${r.adopted.join(", ") || "no item"} — ${how}.${left}`);
          })
          .catch((e) => note(projectSlug, `Adoption failed: ${e instanceof Error ? e.message : String(e)}`))
          .finally(() => this.adoptions.delete(run));
        this.adoptions.add(run);
        return;
      }
      case "start_rescue": {
        const project = this.ownProject(projectSlug);
        const r = await this.startRescue(project.slug, action.goal);
        note(projectSlug, `Rescue ${r.card.id} started; the user talks to it in its own tab.`);
        return;
      }
      case "register_project": {
        this.provisioner.registerProject(action);
        note(projectSlug, `Project ${action.slug} adopted. Its repositories were not touched.`);
        return;
      }
      case "create_project": {
        const project = await this.provisioner.createProject(action);
        note(
          projectSlug,
          `Project ${project.slug} created: ${project.repos.map((r) => r.github).join(", ")}.`,
        );
        return;
      }
    }
  }

  /** A card action a head ran without waiting goes in the undo log and the project's digest (ADR 0026). */
  audit(
    this: Heart,
    project: string,
    card: string,
    action: UndoEntry["action"],
    summary: string,
    before: Card | null,
  ): UndoEntry {
    const entry = this.undoLog.record({ project, card, action, summary, before });
    this.hub.publish({ type: "digest.updated", project }, project);
    return entry;
  }

  /** Cancel a card: a running one stops at its next step. Resolves true when it was running. */
  async cancelCard(this: Heart, project: Project, card: Card, reason: string): Promise<boolean> {
    if (this.runner.cancel(project.slug, card.id, reason)) {
      this.cancelResearch(project.slug, card.id);
      return true;
    }
    await this.setCardStatus(project, card, "cancelled");
    await this.backend.comment(project, card, `### boros cancelled this card\n\n${reason}`);
    return false;
  }

  /**
   * Close an unfinished card whose fix is already on the default branch. A running one stops first and its work
   * stays on its branch. Resolves with the card as it was and the commit's full SHA.
   */
  async closeCard(
    this: Heart,
    project: Project,
    action: Extract<HeadAction, { action: "close_card" }>,
  ): Promise<{ before: Card; commit: string; branch: string }> {
    const before = await this.unfinishedCard(project, action.card);
    const { commit, branch } = await this.commitOnDefaultBranch(project, before, action.commit);
    const key = `${project.slug}/${before.id}`;
    if (this.editing.has(key)) throw new Error(`another change of ${before.id} is being saved: try again`);
    // No new run starts while the card is being closed.
    this.editing.add(key);
    try {
      const why = `Closing it as done: its fix is already on \`${branch}\` (commit ${commit}). ${action.reason}`;
      const run = this.running.get(key);
      if (run) {
        await this.cancelCard(project, before, why);
        await run;
        if ((await this.findCard(project, before.id)).status === "done")
          throw new Error(`${before.id} was merged by its own run before it could be closed`);
      }
      // The janitor deletes a done card's worktree: keep unmerged work on the branch first.
      await this.dropWorktree(project, before);
      await this.setCardStatus(project, before, "done", { merged: false });
      await this.backend.comment(
        project,
        before,
        `### boros closed this card as done\n\nIts fix is already on \`${branch}\`: commit ${commit}.\n\n${action.reason}`,
      );
      await this.backend
        .closePullRequests(project, before, `Closed: the fix of ${before.id} is already in ${commit}.`)
        .catch((e) => this.problem(e, `closing ${before.id}'s pull request`));
      return { before, commit, branch };
    } finally {
      this.editing.delete(key);
    }
  }

  /** The full SHA of `sha` when the card's repository has it on its default branch (origin's, when it has one). */
  async commitOnDefaultBranch(
    this: Heart,
    project: Project,
    card: Card,
    sha: string,
  ): Promise<{ commit: string; branch: string }> {
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo) throw new Error(`card ${card.id} targets unknown repo "${card.repo}"`);
    const git = new Git(repo.path);
    const remote = (await git.tryRun("remote", "get-url", "origin")).ok;
    const fetched = remote ? await git.tryRun("fetch", "origin") : null;
    const name = await git.defaultBranch();
    const branch = remote ? `origin/${name}` : name;
    const found = await git.tryRun("rev-parse", "--verify", "--quiet", `${sha}^{commit}`);
    if (found.ok && (await git.tryRun("merge-base", "--is-ancestor", found.out, branch)).ok)
      return { commit: found.out, branch: name };
    const stale = fetched && !fetched.ok ? ` (fetching origin failed: ${fetched.out})` : "";
    throw new Error(`commit ${sha} is not on the default branch ${name} of ${repo.name}${stale}`);
  }

  // ---------- digest and undo (ADR 0026) ----------

  /** Take back a head action of the undo log; the head is told. */
  async undo(this: Heart, id: string): Promise<UndoEntry> {
    const entry = await undoAction(
      {
        log: this.undoLog,
        project: (slug) => this.projects.get(slug),
        findCard: (project, cardId) => this.findCard(project, cardId),
        running: (project, card) => this.running.has(`${project.slug}/${card.id}`),
        cancel: async (project, card, reason) => {
          await this.cancelCard(project, card, reason);
        },
        restore: async (project, card) => {
          await this.backend.updateCard(project, card);
          this.cacheCard(project.slug, card);
          this.runner.amend(project.slug, card);
          this.hub.publish(
            { type: "card.updated", project: project.slug, cardId: card.id, status: card.status },
            project.slug,
          );
        },
        retry: async (project, card, before, reason) => {
          if (before?.status === "backlog") {
            await this.setCardStatus(project, card, "backlog");
            return;
          }
          this.recovery.drop(project.slug, card.id);
          await this.runner.prepareRetry(project, card, reason);
          await this.setCardStatus(project, card, "ready");
        },
        setStatus: (project, card, status) => this.setCardStatus(project, card, status),
        comment: (project, card, body) =>
          this.backend
            .comment(project, card, body)
            .catch((e) => this.problem(e, `commenting on ${card.id}'s undo`)),
        reopenSweepItem: (undone) => this.reopenSweepItem(undone),
      },
      id,
    );
    this.noteForHead(
      entry.project,
      `The user undid ${entry.id} (${entry.summary.split("\n")[0]}): ${entry.undoNote ?? ""}`,
    );
    this.hub.publish({ type: "digest.updated", project: entry.project }, entry.project);
    return entry;
  }
}
