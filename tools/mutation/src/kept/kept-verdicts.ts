import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TriedInCopy } from "../runs/outcome.ts";
import { isNameTaken } from "../shared/absent.ts";
import type { Settings } from "../shared/settings.ts";
import { markVerdicts, type NoticedWrongChange } from "./mark-of-verdict.ts";

export const FOLDER_OF_KEPT_VERDICTS = "noticed";

type NoticedInCopy = { readonly verdict: NoticedWrongChange; readonly root: string };

function findNoticedByNamedTest({ outcome, copy }: TriedInCopy): NoticedInCopy[] {
  const { mutant, noticedBy } = outcome;
  if (noticedBy === undefined) return [];
  const { file, start, end, kind, replacement } = mutant;
  return [{ verdict: { mutant: { file, start, end, kind, replacement }, noticedBy }, root: copy.dir }];
}

function writeWholeFileUnlessNameTaken(folder: string, name: string, text: string): void {
  const unfinished = join(folder, randomUUID());
  try {
    writeFileSync(unfinished, text);
    linkSync(unfinished, join(folder, name));
  } catch (error) {
    if (!isNameTaken(error)) throw error;
  } finally {
    rmSync(unfinished, { force: true });
  }
}

function keepVerdictsByMark(
  folder: string,
  root: string,
  verdicts: readonly NoticedWrongChange[],
  settings: Settings,
): void {
  const marks = markVerdicts(root, settings, verdicts);
  for (const [place, marked] of marks.entries()) {
    if (marked.kind !== "marked") continue;
    mkdirSync(folder, { recursive: true });
    writeWholeFileUnlessNameTaken(folder, marked.mark, JSON.stringify(verdicts[place]));
  }
}

export function keepNoticedVerdicts(
  preparedFolder: string,
  tried: readonly TriedInCopy[],
  settings: Settings,
  say: (line: string) => void,
): void {
  if (!settings.keptVerdicts) return;
  const folder = join(preparedFolder, FOLDER_OF_KEPT_VERDICTS);
  const noticedInEachCopy = Map.groupBy(tried.flatMap(findNoticedByNamedTest), ({ root }) => root);
  try {
    for (const [root, noticed] of noticedInEachCopy) {
      const verdicts = noticed.map(({ verdict }) => verdict);
      keepVerdictsByMark(folder, root, verdicts, settings);
    }
  } catch (error) {
    const reason = String(error).replaceAll(/\s+/g, " ");
    say(`Verdicts of noticed wrong changes could not be kept, which changes no verdict: ${reason}`);
  }
}
