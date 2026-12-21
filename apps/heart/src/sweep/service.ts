import type { Card, Project, Settings } from "@boros/shared";
import type { CardsBackend } from "../core/backend";
import type { CardIds } from "../db/card-ids";
import type { Db } from "../db/database";
import { scopeMatcher } from "../pipeline/write-request";
import { effectiveRisk } from "../scheduler/risk";
import { type FangReport, type JudgeAnswer, sweepOutcomes } from "../sessions/protocol";
import { commitHunks } from "./commits";
import type { SweepItem, SweepLedger } from "./ledger";
import { type Commit, checklist, commitOf, type ItemResult, itemLine, itemRef, settle } from "./outcome";
import type { TriageJudge } from "./triage";
import { areaOf, type DueSweep, dueSweeps } from "./trigger";

export interface SweepServiceDeps {
  db: Db;
  ledger: SweepLedger;
  backend: Pick<CardsBackend, "createCard" | "comment">;
  cardIds: Pick<CardIds, "assign">;
  settings: () => Settings["sweep"];
  /** The scope settings: the project's own protected patterns make a card high risk. */
  scope: () => Settings["scope"];
  /** Absent: an item that failed too many sweeps becomes a card of its own. */
  judge?: TriageJudge;
  now: () => Date;
  problem: (e: unknown, where: string) => void;
}

/** The judge's choices for an item that failed too many sweeps. */
const RETRY = "retry";
const CARD = "card";
const DROP = "drop";

const ENDED = new Set<Card["status"]>(["done", "cancelled"]);
const DAY_MS = 24 * 60 * 60_000;

/** The kv key that marks a card as a sweep card, with its area. */
const areaKey = (project: string, card: string): string => `sweep-area:${project}/${card}`;

/**
 * Sweep cards (HEART-125, ADR 0116): the sweep ledger's open items are fixed together, at most `cardsPerDay` cards a
 * day per project, each covering every area due of a repository, one commit per item.
 * The tick creates the cards and settles the ones that ended; the card runner settles each item from the fang's
 * report. An item that failed `judgeAfterFailures` sweeps goes to the judge.
 */
export class SweepService {
  /** Items whose judge session is under way (project/id), so a tick never asks twice. */
  private readonly judging = new Set<string>();

  constructor(private readonly d: SweepServiceDeps) {}

  /** The area of a sweep card (its areas, one per line, when it covers several), or null when the card is not one. */
  areaOfCard(project: string, card: string): string | null {
    return this.d.db.kvGet(areaKey(project, card));
  }

  /**
   * One pass over a project's ledger, given its cards: settle the sweep cards that ended, ask the judge about items
   * that failed too often, and create the sweep cards due. Resolves with the ids of the cards created.
   */
  async tick(project: Project, cards: Card[]): Promise<string[]> {
    if (!this.d.settings().enabled) return [];
    this.settleEnded(project, cards);
    await this.judgeFailed(project, cards);
    const created: string[] = [];
    for (const due of this.due(project, cards)) {
      try {
        created.push((await this.create(project, cards, due)).id);
      } catch (e) {
        this.d.problem(e, `creating the sweep card of ${project.slug} ${due.area}`);
      }
    }
    return created;
  }

  /**
   * The sweep cards due now (ADR 0116): never for an area with an open sweep card, and at most `cardsPerDay` a day for
   * the project, each covering every area due of its repository.
   */
  due(project: Project, cards: Card[]): DueSweep[] {
    const dayAgo = this.d.now().getTime() - DAY_MS;
    const busy = new Set<string>();
    let madeToday = 0;
    for (const c of cards) {
      const areas = this.areasOfCard(project.slug, c.id);
      if (areas.length === 0) continue;
      if (Date.parse(c.createdAt) > dayAgo) madeToday++;
      if (!ENDED.has(c.status)) for (const a of areas) busy.add(a);
    }
    const repoOf = this.repoOf(project, cards);
    return dueSweeps(
      this.d.ledger.open(project.slug),
      (i) => `${repoOf(i)}:${areaOf(i.path)}`,
      busy,
      this.d.settings(),
      this.d.now(),
      { madeToday, groupOf: (area) => area.split(":")[0] ?? "" },
    );
  }

  /** Every area a sweep card covers (one per line of its kv record); empty when the card is not one. */
  private areasOfCard(project: string, card: string): string[] {
    return (this.areaOfCard(project, card) ?? "").split("\n").filter(Boolean);
  }

  /** The repository an item belongs to: its finding card's, or the project's first. */
  private repoOf(project: Project, cards: Card[]): (item: SweepItem) => string {
    const first = project.repos[0]?.name ?? "";
    return (item) => cards.find((c) => c.id === item.card)?.repo ?? first;
  }

  private async create(project: Project, cards: Card[], due: DueSweep): Promise<Card> {
    const [repo = ""] = due.area.split(":");
    const folders = due.areas.map((a) => a.split(/:(.*)/s)[1] ?? a);
    const area = folders.join(", ");
    const [id = ""] = this.d.cardIds.assign(
      project.slug,
      cards.map((c) => c.id),
      ["SWEEP-?"],
    );
    const finder = cards.find((c) => c.id === due.items[0]?.card);
    const draft: Card = {
      id,
      title: `Sweep ${area}: ${due.items.length} small finding${due.items.length === 1 ? "" : "s"}`,
      project: project.slug,
      repo,
      type: "chore",
      risk: "low",
      status: "ready",
      version: finder?.version ?? "sweep",
      priorityCritical: false,
      skills: [],
      dependsOn: [],
      consumes: [],
      produces: [],
      writeScope: [...new Set(due.items.map((i) => i.path))],
      tokenBudget: 100_000 + 20_000 * due.items.length,
      acceptance: [
        ...due.items.map(
          (i) =>
            `${itemLine(i)}: ${i.detail} Fixed in one commit naming \`${itemRef(i.id)}\`, or reported obsolete or promoted with its reason.`,
        ),
      ],
      description: [
        `A sweep card (HEART-125) for the sweep ledger's items in ${folders.map((f) => `\`${f}\``).join(", ")}, created because ${due.why}.`,
        "Fix each item in its own commit whose subject names it (`sweep #<id>`), and report every item's outcome in",
        'the report\'s `sweep` list (see the fang protocol, "Sweep cards").',
      ].join(" "),
      references: [],
      createdAt: this.d.now().toISOString(),
    };
    // Recorded before the card exists: a tick that reads the new card always knows it as a sweep card.
    // Every area it covers, one per line: each stays busy while the card is open (ADR 0116).
    this.d.db.kvSet(areaKey(project.slug, id), due.areas.join("\n"));
    const card = await this.d.backend.createCard(project, {
      ...draft,
      risk: effectiveRisk(draft, project.slug, { scope: this.d.scope() }),
      // The card is its issue (boros#850): its title carries no `<ID> ` prefix.
      issueIdentity: true,
    });
    this.d.ledger.take(
      project.slug,
      due.items.map((i) => i.id),
      card.id,
    );
    return card;
  }

  /** What a sweep card's fang is told about its items; empty for any other card. */
  brief(project: string, card: Card): string {
    if (this.areaOfCard(project, card.id) === null) return "";
    const items = this.d.ledger
      .ofCard(project, card.id)
      .filter((i) => i.status === "sweeping" || i.status === "fixed");
    if (items.length === 0) return "";
    return [
      "## Sweep items",
      "",
      "This is a sweep card: fix each item below in its own commit (`git commit`) whose subject names it, as in",
      `\`docs(${card.id}): fix the stale flag (${itemRef(items[0]?.id ?? 0)})\`. List every item in the report's \`sweep\``,
      "array: `done` (its commit is on the branch), `obsolete` or `promoted` (each with its `reason`), or `failed`.",
      "",
      "If the sandbox prevents commits, leave edits unstaged. For existing text files, run",
      "git diff --no-color --no-ext-diff --no-textconv --no-renames -U0 HEAD",
      `If the latest commit is exactly "wip(${card.id}): blocked", use HEAD^ instead of HEAD to include its edits.`,
      'Then number all @@ hunks starting at 1 across files. Report each done item with "hunks":[1,2] etc.',
      "Assign every hunk exactly once. The heart commits each group for you. Never bypass the sandbox.",
      ...items.map((i) => `- ${itemLine(i)}, found by ${i.card}: ${i.detail}`),
    ].join("\n");
  }

  /**
   * Settle a sweep card's report against its branch's commits (newest first): fixed items wait for the merge,
   * obsolete ones end, promoted ones become cards of their own, failed ones go back to the ledger (or to the judge).
   * Resolves with each item's result; empty for a card that is not a sweep card.
   */
  async settleReport(
    project: Project,
    card: Card,
    report: Pick<FangReport, "sweep">,
    commits: Commit[],
    cwd?: string,
  ): Promise<ItemResult[]> {
    if (this.areaOfCard(project.slug, card.id) === null) return [];
    const items = this.d.ledger
      .ofCard(project.slug, card.id)
      .filter((i) => i.status === "sweeping" || i.status === "fixed");
    const outcomes = sweepOutcomes(report.sweep);
    if (cwd && items.length) {
      const allowed = new Set(items.filter((i) => !commitOf(i.id, commits)).map((i) => i.id));
      const tip = commits[0];
      const blockedTip = tip?.subject === `wip(${card.id}): blocked` ? tip.sha : undefined;
      const created = await commitHunks(cwd, outcomes, allowed, scopeMatcher(card), blockedTip);
      commits = [...created, ...commits];
    }
    const results = settle(items, outcomes, commits);
    for (const r of results) {
      if (r.result === "fixed") this.d.ledger.fixed(project.slug, r.item.id, r.commit.sha);
      else if (r.result === "obsolete") this.d.ledger.close(project.slug, r.item.id, "obsolete", r.reason);
      else if (r.result === "promoted") await this.promote(project, card, r.item, r.reason);
      else this.fail(project.slug, r.item, `${card.id}: ${r.reason}`);
    }
    return results;
  }

  /** The checklist of a sweep card's items for its pull request; empty for any other card. */
  checklist(project: string, card: Card, commits: Commit[]): string {
    if (this.areaOfCard(project, card.id) === null) return "";
    const items = this.d.ledger.ofCard(project, card.id);
    return items.length === 0 ? "" : checklist(items, commits);
  }

  /** Sweep cards that ended: a merged card's fixed items are done; every other item it held failed the sweep. */
  settleEnded(project: Project, cards: Card[]): void {
    const held = [
      ...this.d.ledger.withStatus(project.slug, "sweeping"),
      ...this.d.ledger.withStatus(project.slug, "fixed"),
    ];
    for (const item of held) {
      const card = cards.find((c) => c.id === item.sweepCard);
      // A card the list does not have is never guessed ended: it may be new.
      if (!card || !ENDED.has(card.status)) continue;
      if (card.status === "done" && item.status === "fixed")
        this.d.ledger.close(project.slug, item.id, "done", `merged with ${card.id}`);
      else
        this.fail(
          project.slug,
          item,
          card.status === "done" ? `${card.id} merged without fixing it` : `${card.id} was cancelled`,
        );
    }
  }

  private fail(project: string, item: SweepItem, reason: string): void {
    this.d.ledger.fail(project, item.id, reason, this.d.settings().judgeAfterFailures);
  }

  /** A sweep item becomes a FIX card of its own; resolves with its id. `from`: the card it comes from, if any. */
  async promote(project: Project, from: Card | null, item: SweepItem, reason: string): Promise<string> {
    const [id = ""] = this.d.cardIds.assign(project.slug, [], ["FIX-?"]);
    const draft: Card = {
      id,
      title: item.title,
      project: project.slug,
      repo: from?.repo ?? project.repos[0]?.name ?? "",
      type: "fix",
      risk: "low",
      status: "ready",
      version: from?.version ?? "sweep",
      priorityCritical: false,
      skills: [],
      dependsOn: [],
      consumes: [],
      produces: [],
      writeScope: [item.path],
      tokenBudget: 100_000,
      acceptance: [item.detail, `Only ${item.path} changes.`],
      references: [],
      createdAt: this.d.now().toISOString(),
    };
    const card = await this.d.backend.createCard(project, {
      ...draft,
      risk: effectiveRisk(draft, project.slug, { scope: this.d.scope() }),
      // The card is its issue (boros#850): its title carries no `<ID> ` prefix.
      issueIdentity: true,
    });
    this.d.ledger.close(project.slug, item.id, "promoted", `${reason} (${card.id})`);
    await this.d.backend
      .comment(
        project,
        card,
        `### Promoted from the sweep ledger (${itemRef(item.id)})\n\n${reason}\n\n${item.detail}`,
      )
      .catch((e: unknown) => this.d.problem(e, `commenting on ${card.id}`));
    return card.id;
  }

  /**
   * Items that failed `judgeAfterFailures` sweeps go to the judge: sweep it again, make it a card of its own, or drop
   * it. A judge that gives no verdict makes it a card, so a real problem is never lost.
   */
  async judgeFailed(project: Project, cards: Card[]): Promise<void> {
    const items = this.d.ledger
      .withStatus(project.slug, "judging")
      .filter((i) => !this.judging.has(`${project.slug}/${i.id}`));
    if (items.length === 0) return;
    for (const i of items) this.judging.add(`${project.slug}/${i.id}`);
    try {
      const answers = this.d.judge
        ? await this.d.judge
            .judge({
              project,
              card: cards.find((c) => c.id === items[0]?.sweepCard) ?? null,
              risk: null,
              questions: items.map((i) => ({
                id: `sweep-${i.id}`,
                kind: "sweep-item",
                text: [
                  `This sweep ledger item failed ${i.failures} sweeps. Sweep it again (\`${RETRY}\`), make it a card of`,
                  `its own (\`${CARD}\`: a real problem, too big for a sweep) or drop it (\`${DROP}\`: no longer worth`,
                  "fixing, or not a problem)? Read the file it names, and give your reason as the rationale.",
                  "",
                  `Item: ${i.title}`,
                  `File: ${i.path}`,
                  `Detail: ${i.detail}`,
                  `Last failure: ${i.outcomeReason ?? "unknown"}`,
                ].join("\n"),
                options: [RETRY, CARD, DROP],
                recommended: CARD,
              })),
            })
            .catch((e: unknown) => {
              this.d.problem(e, `judging ${project.slug}'s failed sweep items`);
              return [] as JudgeAnswer[];
            })
        : [];
      for (const item of items) {
        const answer = answers.find((a) => a.id === `sweep-${item.id}`);
        const choice = answer?.verdict === "decide" ? answer.choice.trim().toLowerCase() : null;
        const why = answer?.verdict === "decide" ? answer.rationale : "the judge gave no verdict";
        const from = cards.find((c) => c.id === item.sweepCard) ?? null;
        if (choice === RETRY) this.d.ledger.reopen(project.slug, item.id, `the judge: ${why}`);
        else if (choice === DROP) this.d.ledger.close(project.slug, item.id, "obsolete", `the judge: ${why}`);
        // A card that cannot be filed now leaves the item with the judge: the next tick asks again.
        else
          await this.promote(project, from, item, `the judge: ${why}`).catch((e: unknown) =>
            this.d.problem(e, `promoting sweep item ${item.id} of ${project.slug}`),
          );
      }
    } finally {
      for (const i of items) this.judging.delete(`${project.slug}/${i.id}`);
    }
  }
}
