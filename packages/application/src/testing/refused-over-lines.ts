import { type GateOutcome, PolicySchema, type UnnoticedChanges } from "@boros/kernel";
import { ChecksWithTrunkReadApart } from "./checked-projects.ts";
import { DONE } from "./endings.ts";
import { FakeWorld } from "./fakes.ts";
import { EVERY_CHANGE_IS_READ } from "./newer-trunk.ts";
import { landOnce, PAGE } from "./refused-on-newer-trunk.ts";

export const PRICE = "src/price.ts";
export const TEST_OF_PRICE = "src/price.test.ts";
export const NOTES_FROM_ELSEWHERE = "docs/notes.md";
export const DETAIL_OF_REFUSAL_OVER_LINES = `${PRICE}:3: survived, run it again with --patch`;

export const TWO_REFUSED_LINES: UnnoticedChanges = {
  kind: "lines",
  lines: [
    { path: PRICE, line: 3, wrong: "`round();` left out; `<=` for `<`" },
    { path: PAGE, line: 8, wrong: "`case` left out" },
  ],
};

export const SHORT_MENDS_OF_TWO_LINES = PolicySchema.parse({
  ...EVERY_CHANGE_IS_READ,
  maxAttemptsPerStep: 4,
  gates: { rerunsOnFailure: 0, shortMendLines: 2 },
});

export type FilesAtStart = Readonly<Record<"price" | "test" | "notes", string | undefined>>;

export function shopRefusedOverLines(
  trunk: "moves" | "stays",
  unnoticedChanges: UnnoticedChanges | "not told" = TWO_REFUSED_LINES,
) {
  const world = new FakeWorld();
  const { memory } = world;
  const filesAtStart: FilesAtStart[] = [];
  world.onRun = ({ step, attempt, workspace: { path } }) => {
    const read = (file: string) => memory.read(path, file);
    filesAtStart.push({ price: read(PRICE), test: read(TEST_OF_PRICE), notes: read(NOTES_FROM_ELSEWHERE) });
    if (attempt > 1) memory.write(path, TEST_OF_PRICE, "expects the price\n");
    else if (step === 0) memory.write(path, PRICE, "the price\n");
    else memory.write(path, PAGE, "the page\n");
    if (step === 1 && trunk === "moves") landOnce(world, NOTES_FROM_ELSEWHERE, "from elsewhere\n");
    return DONE;
  };
  const refused: GateOutcome = {
    kind: "failed",
    gate: "mutation",
    detail: DETAIL_OF_REFUSAL_OVER_LINES,
    certain: true,
    ...(unnoticedChanges === "not told" ? {} : { unnoticedChanges }),
  };
  const checks = new ChecksWithTrunkReadApart();
  checks.onChecks = (commit) =>
    memory.repository.filesOf(commit).has(TEST_OF_PRICE) ? { kind: "passed" } : refused;
  return { world, checks, filesAtStart };
}
