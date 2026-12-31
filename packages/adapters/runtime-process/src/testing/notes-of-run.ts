import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EffectRef } from "@boros/application";
import type { TemporaryFolderFound } from "@boros/application/testing";

export const LEFT_BY_RUN = "left-by-run";
export const TARGET_OF_LINK = "of-someone-else";

export type RunWithNotes = { readonly run: EffectRef; readonly workspace: { readonly path: string } };

export function noteOfRun({ run, workspace }: RunWithNotes, name: string): string {
  return join(workspace.path, `${name}-${run.stream}-${run.id}`);
}

export function readTemporaryFolderFoundBy(asked: RunWithNotes): TemporaryFolderFound {
  const [path = "", ...names] = readFileSync(noteOfRun(asked, "found"), "utf8").split("\n");
  return { path, names };
}
