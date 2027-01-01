import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Mutant } from "../../mutants/mutant.ts";
import type { Target } from "../../runs/outcome.ts";
import { settingsOf } from "../../shared/settings.ts";
import { keepAsNoticed } from "../../testing/kept-in-folder.ts";
import {
  CHANGED,
  NOTICED,
  NOTICING_TEST,
  PROJECT_TO_MARK,
  writeProjectInFolder,
} from "../../testing/project-to-mark.ts";
import { takeKeptVerdicts } from "../taken-verdicts.ts";

vi.setConfig({ testTimeout: 120_000 });

const top = mkdtempSync(join(tmpdir(), "boros-taken-drawn-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const root = join(top, "project");
writeProjectInFolder(root, PROJECT_TO_MARK);

const FILES_WITH_WRONG_CHANGES = [CHANGED, "packages/cart/src/round.ts"];
const WRONG_CHANGES: readonly Mutant[] = FILES_WITH_WRONG_CHANGES.flatMap((file) =>
  [10, 20, 30].map((start) => ({
    ...NOTICED.mutant,
    file,
    start,
    line: 1,
    at: start,
    shown: "made wrong",
    scope: -1,
  })),
);

type WrittenVerdict = { readonly mutant: Mutant; readonly mark: string; readonly written: string };

const VERDICTS: readonly WrittenVerdict[] = WRONG_CHANGES.map((mutant, place) => {
  const folder = join(top, `alone-${place}`);
  keepAsNoticed(root, folder, [mutant], NOTICING_TEST);
  const [mark = ""] = readdirSync(join(folder, "noticed"));
  return { mutant, mark, written: readFileSync(join(folder, "noticed", mark), "utf8") };
});

const keptAs = fc.constantFrom("kept", "cut short", "under another name", "not kept");
const drawnVerdicts = fc.tuple(
  ...VERDICTS.map((verdict) => fc.record({ verdict: fc.constant(verdict), offered: fc.boolean(), keptAs })),
);
type DrawnVerdicts = typeof drawnVerdicts extends fc.Arbitrary<infer Drawn> ? Drawn : never;

let folders = 0;

function keepDrawnVerdicts(drawn: DrawnVerdicts): string {
  const folder = join(top, `drawn-${++folders}`);
  const kept = join(folder, "noticed");
  mkdirSync(kept, { recursive: true });
  for (const { verdict, keptAs } of drawn) {
    const { mark, written } = verdict;
    if (keptAs === "kept") writeFileSync(join(kept, mark), written);
    if (keptAs === "cut short") writeFileSync(join(kept, mark), written.slice(0, -1));
    if (keptAs === "under another name") writeFileSync(join(kept, `${mark}0`), written);
  }
  return folder;
}

function takeDrawnVerdicts(drawn: DrawnVerdicts, keptVerdicts: boolean) {
  const mutants = drawn.flatMap(({ verdict, offered }) => (offered ? [verdict.mutant] : []));
  const offered: Target[] = [...Map.groupBy(mutants, ({ file }) => file)].map(([file, ofFile]) => ({
    file,
    text: PROJECT_TO_MARK[file] ?? "",
    mutants: ofFile,
  }));
  const settings = { ...settingsOf(root), keptVerdicts };
  const folder = keepDrawnVerdicts(drawn);
  const offer = { root, patch: "a change", offered, settings, insideARun: false };
  const { taken, triedAnyway, left } = takeKeptVerdicts(offer, folder);
  return {
    offered,
    mutants,
    taken,
    triedAnyway,
    left,
    mutantsLeft: left.flatMap((target) => target.mutants),
  };
}

describe("whatever verdicts are kept", () => {
  it("what is taken and what is left add up to the change, and of the whole verdicts one is left to try", async () => {
    const countsTaken = new Set<number>();
    await fc.assert(
      fc.property(drawnVerdicts, (drawn) => {
        const { mutants, taken, triedAnyway, mutantsLeft } = takeDrawnVerdicts(drawn, true);
        expect(taken.filter((mutant) => mutantsLeft.includes(mutant))).toEqual([]);
        expect(mutants.filter((mutant) => taken.includes(mutant) || mutantsLeft.includes(mutant))).toEqual(
          mutants,
        );
        expect(taken.length + mutantsLeft.length).toBe(mutants.length);
        const whole = drawn.flatMap(({ verdict, offered, keptAs }) =>
          offered && keptAs === "kept" ? [verdict.mutant] : [],
        );
        expect(whole.filter((mutant) => taken.includes(mutant) || triedAnyway.includes(mutant))).toEqual(
          whole,
        );
        expect(triedAnyway.length).toBe(whole.length === 0 ? 0 : 1);
        expect(taken.length + triedAnyway.length).toBe(whole.length);
        expect(triedAnyway.filter((mutant) => !mutantsLeft.includes(mutant))).toEqual([]);
        countsTaken.add(taken.length);
      }),
    );
    expect(countsTaken.size).toBeGreaterThan(2);
  });

  it("all is left as it was offered with the key off, and with nothing kept", async () => {
    await fc.assert(
      fc.property(drawnVerdicts, (drawn) => {
        const off = takeDrawnVerdicts(drawn, false);
        expect([off.taken, off.triedAnyway, off.left]).toEqual([[], [], off.offered]);
        const nothingKept = drawn.map((one) => ({ ...one, keptAs: "not kept" as const }));
        const on = takeDrawnVerdicts(nothingKept, true);
        expect([on.taken, on.triedAnyway, on.left]).toEqual([[], [], on.offered]);
      }),
    );
  });
});
