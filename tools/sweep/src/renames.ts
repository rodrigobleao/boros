import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { declarationsOfCodeNamed } from "@boros/mutation/proof/declarations.ts";
import { describeRow, holderAfterTable, type RowOfTable } from "@boros/mutation/proof/table.ts";
import { withProjectOfRepository } from "./project.ts";
import { type EditOfName, placesReferredBy, renameOfRow } from "./references.ts";

export type OutcomeOfRenames =
  | Readonly<{ kind: "renamed"; paths: readonly string[] }>
  | Readonly<{ kind: "refused"; reasons: readonly string[] }>;

type EditOfRow = Readonly<{ row: RowOfTable; edit: EditOfName }>;

type PlaceOfNewName = string;

function describePlaceOfNewName(path: string, position: number): PlaceOfNewName {
  return `${path}:${position}`;
}

function editsInOrderOfPlace(editsOfRows: readonly EditOfRow[]): EditOfRow[] {
  return [...editsOfRows].sort(
    (one, other) => one.edit.path.localeCompare(other.edit.path) || one.edit.start - other.edit.start,
  );
}

function editsThatOverlap(editsOfRows: readonly EditOfRow[]): string[] {
  const placesEdited = new Set<string>();
  return editsOfRows.flatMap(({ edit }) => {
    const place = `${edit.path} at ${edit.start}`;
    if (!placesEdited.has(place)) {
      placesEdited.add(place);
      return [];
    }
    return [`two rows rename one place, ${place}`];
  });
}

function textsAfterEdits(textsBefore: ReadonlyMap<string, string>, editsOfRows: readonly EditOfRow[]) {
  const texts = new Map(textsBefore);
  for (const { edit } of [...editsOfRows].reverse()) {
    const text = texts.get(edit.path) ?? "";
    texts.set(edit.path, `${text.slice(0, edit.start)}${edit.text}${text.slice(edit.end)}`);
  }
  return texts;
}

function placesOfNewNames(editsOfRows: readonly EditOfRow[]): Map<RowOfTable, Set<PlaceOfNewName>> {
  const places = new Map<RowOfTable, Set<PlaceOfNewName>>();
  let shift = 0;
  editsOfRows.forEach(({ row, edit }, index) => {
    if (editsOfRows[index - 1]?.edit.path !== edit.path) shift = 0;
    const placesOfRow = places.get(row) ?? new Set<PlaceOfNewName>();
    placesOfRow.add(describePlaceOfNewName(edit.path, edit.start + shift + edit.newNameAt));
    places.set(row, placesOfRow);
    shift += edit.text.length - (edit.end - edit.start);
  });
  return places;
}

function rowsWhoseNewNameChangedMeaning(
  root: string,
  rows: readonly RowOfTable[],
  expectedPlaces: ReadonlyMap<RowOfTable, ReadonlySet<PlaceOfNewName>>,
): string[] {
  return withProjectOfRepository(root, (repository) =>
    [...expectedPlaces].flatMap(([row, expected]) => {
      const sourceFile = repository.project.program.getSourceFile(join(repository.root, row.file));
      // unobservable: types: a row reaches here only when its file was found by the rename, which refuses a row of no file
      if (sourceFile === undefined) return [];
      const [declaration] = declarationsOfCodeNamed(sourceFile, row.to, holderAfterTable(row, rows));
      const found = new Set<PlaceOfNewName>();
      if (declaration !== undefined) {
        // unobservable: fence: the rename filtered the fields out with this kind, and after it no shorthand holds the new name
        const { places } = placesReferredBy(repository, declaration.identifier, declaration.kind);
        for (const { path, identifier } of places)
          found.add(describePlaceOfNewName(path, identifier.getStart()));
      }
      const isSamePlaces = found.size === expected.size && [...found].every((place) => expected.has(place));
      return isSamePlaces
        ? []
        : [`${describeRow(row)}: the new name would mean another thing in reach of it`];
    }),
  );
}

function editsOfTable(
  root: string,
  rows: readonly RowOfTable[],
): Readonly<{ edits: EditOfRow[]; refusals: string[] }> {
  const renames = withProjectOfRepository(root, (repository) =>
    rows.map((row) => ({ row, rename: renameOfRow(repository, row, rows) })),
  );
  const refusals = renames.flatMap(({ rename }) => (rename.kind === "refused" ? [rename.reason] : []));
  const edits = editsInOrderOfPlace(
    renames.flatMap(({ row, rename }): EditOfRow[] => {
      switch (rename.kind) {
        case "edits":
          return rename.edits.map((edit) => ({ row, edit }));
        case "applied":
        case "refused":
          return [];
        default:
          return rename satisfies never;
      }
    }),
  );
  return { edits, refusals: refusals.length > 0 ? refusals : editsThatOverlap(edits) };
}

export function renameNamesOfTable(root: string, rows: readonly RowOfTable[]): OutcomeOfRenames {
  const { edits, refusals } = editsOfTable(root, rows);
  if (refusals.length > 0) return { kind: "refused", reasons: refusals };
  const paths = [...new Set(edits.map(({ edit }) => edit.path))];
  const textsBefore = new Map(paths.map((path) => [path, readFileSync(join(root, path), "utf8")]));
  for (const [path, text] of textsAfterEdits(textsBefore, edits)) writeFileSync(join(root, path), text);
  const meaningsLost = rowsWhoseNewNameChangedMeaning(root, rows, placesOfNewNames(edits));
  if (meaningsLost.length === 0) return { kind: "renamed", paths };
  for (const [path, text] of textsBefore) writeFileSync(join(root, path), text);
  return { kind: "refused", reasons: meaningsLost };
}
