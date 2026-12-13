import type { Card } from "@boros/shared";
import type { EvalCase } from "./case";
import {
  buildCase,
  type CaseSource,
  type Commit,
  commitCases,
  commitsOf,
  ExtractError,
  mainHistory,
  openSuite,
  repoPath,
} from "./extract";

export const SEED_MIN = 15;
export const SEED_MAX = 30;
const SMOKE = 5;
const MIN_HOLDOUT = 4;
const HOLDOUT_SHARE = 0.3;

/**
 * How many of the new cases to hold out and to mark as smoke, so the whole suite has about 30% hold-out (at least 4)
 * and 5 smoke cases. The flags of existing cases never change: a case already used in tuning cannot be held out.
 */
export function subsetSizes(
  added: number,
  existing: Pick<EvalCase, "holdout" | "smoke">[],
): { holdout: number; smoke: number } {
  const total = added + existing.length;
  const wanted = Math.max(MIN_HOLDOUT, Math.round(total * HOLDOUT_SHARE));
  const holdout = Math.min(added, Math.max(0, wanted - existing.filter((c) => c.holdout).length));
  const smoke = Math.max(0, SMOKE - existing.filter((c) => c.smoke && !c.holdout).length);
  return { holdout, smoke: Math.min(smoke, added - holdout) };
}

/** `n` items spread evenly over the list. */
function spread<T>(items: T[], n: number): Set<T> {
  return new Set(
    items.filter((_, i) => Math.floor(((i + 1) * n) / items.length) > Math.floor((i * n) / items.length)),
  );
}

export interface SeedResult {
  /** The cases added, newest merge first. */
  cases: EvalCase[];
  /** Merged cards that were looked at and cannot be a case. */
  skipped: Array<{ card: string; reason: string }>;
}

/**
 * `boros eval seed`: the project's latest merged cards whose merge added tests (15 to 30) become cases, committed
 * together, with the hold-out and smoke subsets marked. Writes nothing when fewer than 15 qualify.
 */
export async function seedSuite(source: CaseSource): Promise<SeedResult> {
  const cards = await source.backend.listCards(source.project);
  const suite = await openSuite(source.evalsDir);
  // A card held as `problem-<card>` already counts once: seeding it again as `<card>` would count its task twice.
  const present = new Set(suite.cases.map((c) => c.id.replace(/^problem-/, "")));
  const skipped: SeedResult["skipped"] = [];
  const skip = (e: unknown) => {
    if (!(e instanceof ExtractError)) throw e;
    skipped.push({ card: e.card, reason: e.reason });
  };

  const histories = new Map<string, Commit[]>();
  const merged: Array<{ card: Card; history: Commit[]; age: number }> = [];
  for (const card of cards) {
    if (card.status !== "done" || present.has(card.id)) continue;
    try {
      const repo = repoPath(source.project, card);
      const history = histories.get(repo) ?? (await mainHistory(repo));
      histories.set(repo, history);
      const [latest] = commitsOf(history, card.id);
      // Position in the history orders the merges, newest first; a card without one is refused by buildCase.
      merged.push({ card, history, age: latest ? history.indexOf(latest) : Number.MAX_SAFE_INTEGER });
    } catch (e) {
      skip(e);
    }
  }
  merged.sort((a, b) => a.age - b.age || a.card.id.localeCompare(b.card.id));

  const picked: EvalCase[] = [];
  for (const { card, history } of merged) {
    if (picked.length === SEED_MAX) break;
    try {
      const candidate = await buildCase(source.project, card, history);
      if (!candidate.addsTests) throw new ExtractError(card.id, "its merge added no test");
      picked.push(candidate.case);
    } catch (e) {
      skip(e);
    }
  }
  if (picked.length < SEED_MIN)
    throw new Error(
      `only ${picked.length} merged cards of ${source.project.slug} can become new cases; seeding needs ${SEED_MIN}` +
        skipped.map((s) => `\n  skipped ${s.card}: ${s.reason}`).join(""),
    );

  const sizes = subsetSizes(picked.length, suite.cases);
  const holdout = spread(picked, sizes.holdout);
  const smoke = spread(
    picked.filter((c) => !holdout.has(c)),
    sizes.smoke,
  );
  const cases = picked.map((c) => ({ ...c, holdout: holdout.has(c), smoke: smoke.has(c) }));
  await commitCases(suite.dir, cases, `test: seed ${cases.length} eval cases of ${source.project.slug}`);
  return { cases, skipped };
}
