import { createHash } from "node:crypto";
import { relative, resolve, sep } from "node:path";
import type { Card, EventName } from "@boros/shared";
import type { Heart } from "../heart";
import { type Candidate, ProblemMatcher } from "../pipeline/duplicates";
import { environmentCode } from "../scheduler/environment";
import { effectiveRisk } from "../scheduler/risk";
import { MACHINE_PROBLEM_EVERY_MS } from "./support";

/** Notifications and the problems the heart reports or files. */
export class HeartProblems {
  // ---------- notifications ----------

  notify(this: Heart, event: EventName, title: string, body: string, url?: string): void {
    void this.notifier.emit(event, title, body, url).catch(() => {});
  }

  problem(this: Heart, e: unknown, where = "heart"): void {
    void this.reportProblem(e, where);
  }

  /**
   * A problem of the heart itself: notified, and filed once as a FIX card in boros's own project for the source file
   * it came from, so it gets fixed without anyone watching. Never throws.
   */
  async reportProblem(this: Heart, e: unknown, where = "heart"): Promise<void> {
    const message = e instanceof Error ? e.message : String(e);
    // Offline is no problem of boros (FIX-77): one notification for the whole outage, none per failed call.
    if ((await this.connectivity.failed(e)) === "offline") {
      this.d.log?.warn(`offline: ${where}: ${message}`);
      return;
    }
    const code = environmentCode(e);
    if (code) {
      this.machineProblem(code, where, message);
      return;
    }
    this.notify("heart.problem", `Problem in ${where}`, message.slice(0, 300));
    await this.fileProblem(e, where, message).catch((err: unknown) =>
      this.d.log?.warn(
        `could not file a card for a heart problem: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }

  /**
   * The machine or the network failed (principle 7): a warning, never a FIX card, at most once per code per hour so
   * a full disk does not notify on every write. Logged every time.
   */
  machineProblem(
    this: Heart,
    code: string,
    where: string,
    message: string,
    event: "machine.problem" | "disk.low" = "machine.problem",
  ): void {
    this.d.log?.warn(`machine problem in ${where} (${code}): ${message}`);
    const key = `${event}.${code}`;
    const last = Date.parse(this.d.db.kvGet(key) ?? "");
    const now = this.now();
    if (Number.isFinite(last) && now.getTime() - last < MACHINE_PROBLEM_EVERY_MS) return;
    this.d.db.kvSet(key, now.toISOString());
    this.notify(event, `Machine problem in ${where}: ${code}`, message.slice(0, 300));
  }

  async fileProblem(this: Heart, e: unknown, where: string, message: string): Promise<void> {
    const root = resolve(this.d.paths.repo);
    const project = this.projects.list().find((p) => p.repos.some((r) => resolve(r.path) === root));
    const repo = project?.repos.find((r) => resolve(r.path) === root);
    if (!project || !repo) return;
    const stack = e instanceof Error ? (e.stack ?? "") : "";
    const path = stack
      .split("\n")
      .map((l) => /((?:\/|[A-Za-z]:\\)[^():\s]+):\d+:\d+/.exec(l)?.[1])
      .find((f): f is string => !!f && f.startsWith(root + sep) && !f.includes("node_modules"));
    if (!path) return;
    const file = relative(root, path).split(sep).join("/");
    // Paths and numbers vary between occurrences of one problem: the key ignores them.
    const shape = `${where}|${message.replace(/\S*\/\S+/g, "<path>").replace(/\d+/g, "#")}`;
    const key = `problem.filed.${createHash("sha1").update(shape).digest("hex").slice(0, 16)}`;
    if (this.d.db.kvGet(key)) return;
    const title = `Heart problem in ${where}: ${message.replace(/\s+/g, " ").slice(0, 80)}`;
    const candidate: Candidate = { title, paths: [file], evidence: message.slice(0, 300) };
    const matcher = new ProblemMatcher(this.judge);
    // The judge is asked before filing, so that other problems do not wait for it (HEART-109).
    await matcher.match(
      project,
      candidate,
      this.trackedProblems(project, await this.backend.listCards(project)),
    );
    await this.filing(project, async () => {
      if (this.d.db.kvGet(key)) return;
      const all = await this.backend.listCards(project);
      const { same, related } = await matcher.match(project, candidate, this.trackedProblems(project, all));
      // A bug does not wait for a sweep: it becomes a card, and the sweep item that recorded it ends.
      const promote = same !== undefined && this.waitingItem(project, same);
      if (same && !promote) {
        await this.joinProblem(project, same, "the heart", `${where}: ${message.slice(0, 300)}`);
        this.d.db.kvSet(key, same.ref);
        this.noteForHead(project.slug, `A problem of the heart joined ${same.ref}: ${title}.`);
        return;
      }
      const [id = ""] = this.cardIds.assign(
        project.slug,
        all.map((c) => c.id),
        ["FIX-?"],
      );
      const draft: Card = {
        id,
        title,
        project: project.slug,
        repo: repo.name,
        type: "fix",
        risk: "low",
        status: "ready",
        version: "v1",
        priorityCritical: false,
        skills: [],
        dependsOn: [],
        consumes: [],
        produces: [],
        writeScope: [file],
        tokenBudget: 100_000,
        acceptance: [
          `The heart no longer reports this problem in ${where}: ${message.slice(0, 300)}`,
          "A test reproduces the problem and passes after the fix.",
          "The project's checks pass.",
        ],
        references: [],
        createdAt: this.now().toISOString(),
      };
      const card = await this.backend.createCard(project, {
        ...draft,
        risk: effectiveRisk(draft, project.slug),
      });
      this.d.db.kvSet(key, card.id);
      await this.backend
        .comment(
          project,
          card,
          `### Found by the heart\n\n${where}: ${message}\n\n\`\`\`\n${stack.split("\n").slice(0, 12).join("\n")}\n\`\`\``,
        )
        .catch(() => {});
      if (same?.kind === "sweep")
        this.sweep.close(project.slug, same.item, "promoted", `${card.id} fixes it`);
      const link = same ?? related;
      if (link) await this.relateCard(project, card, link);
      this.noteForHead(project.slug, `A problem of the heart became ${card.id}: ${title}.`);
    });
  }
}
