import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OutcomesFileSchema } from "../runs/outcomes-file.ts";
import { runMutationTool } from "./mutation-tool.ts";
import {
  addingAll,
  LOCK_THAT_NAMES_VITEST,
  makeBare,
  namesCode,
  namesTest,
  PRICE,
  PRICE_TEST,
} from "./shop.ts";

export const EVERY_ONE_WAS_TAKEN =
  "Mutation: every wrong change that this change offers was taken as noticed, and none was left to try.";

export function sayTaken(taken: string, tried: number): string {
  return `Taken as noticed from the verdicts that earlier rounds kept: ${taken} of the whole change. Tried by this call: ${tried}.`;
}

export function makeProjectOfNames(
  top: string,
  names: number,
  held: number,
  more: Readonly<Record<string, string>> = {},
) {
  const inside = mkdtempSync(join(top, "project-"));
  const root = join(inside, "project");
  const files = { [PRICE]: namesCode(names), [PRICE_TEST]: namesTest(held), ...more };
  makeBare(root, { "pnpm-lock.yaml": LOCK_THAT_NAMES_VITEST, ...files });
  const patch = join(inside, "change.patch");
  writeFileSync(patch, addingAll(PRICE, files[PRICE] ?? ""));
  const folder = join(inside, "parts");
  const change = ["--root", root, "--patch", patch, "--copies", "1"];
  const outcomesFile = join(inside, "outcomes.json");
  const runRound = (shard = "1/1", preparedFolder = folder, ...others: readonly string[]) => {
    const asked = ["--shard", shard, "--prepared", preparedFolder, "--outcomes", outcomesFile, ...others];
    const { status, printed } = runMutationTool([...change, ...asked]);
    const outcomes = OutcomesFileSchema.parse(JSON.parse(readFileSync(outcomesFile, "utf8")));
    return { status, printed, tried: outcomes.map(({ line, result }) => `${line} ${result}`) };
  };
  return { inside, root, patch, folder, kept: join(folder, "noticed"), change, runRound };
}
