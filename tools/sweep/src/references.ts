import { join, relative } from "node:path";
import { type Identifier, isIdentifier } from "typescript/ast";
import type { NodeHandle, ReferencedSymbolEntry } from "typescript/sync";
import {
  declarationsNamed,
  declarationsOfCodeNamed,
  type KindOfDeclaration,
  kindOfDeclarationNamed,
  kindOfDeclarationOf,
} from "./declarations.ts";
import { type PlaceOfName, placeOfName } from "./places.ts";
import type { ProjectOfRepository } from "./project.ts";
import { describeRow, holderAfterTable, type RowOfTable } from "./table.ts";

export type EditOfName = Readonly<{
  path: string;
  start: number;
  end: number;
  text: string;
  newNameAt: number;
}>;

export type RenameOfRow =
  | Readonly<{ kind: "edits"; edits: readonly EditOfName[] }>
  | Readonly<{ kind: "applied" }>
  | Readonly<{ kind: "refused"; reason: string }>;

type NamedPlace = Readonly<{ path: string; identifier: Identifier }>;

const FOLDER_OF_DEPENDENCIES = "node_modules";
const SEPARATOR_OF_KEY_AND_VALUE = ": ";

function refuseRow(row: RowOfTable, reason: string): RenameOfRow {
  return { kind: "refused", reason: `${describeRow(row)}: ${reason}` };
}

function describePlace({ path, identifier }: NamedPlace): string {
  return `${path} at ${identifier.getStart()}`;
}

function isPlaceTaken(kind: KindOfDeclaration, place: PlaceOfName): boolean {
  if (place === "shorthand") return true;
  return kind === "binding" ? place === "binding" : place === "method";
}

function editOfPlace(row: RowOfTable, kind: KindOfDeclaration, named: NamedPlace): EditOfName {
  const { identifier, path } = named;
  const place = { path, start: identifier.getStart(), end: identifier.end };
  if (placeOfName(identifier) !== "shorthand") return { ...place, text: row.to, newNameAt: 0 };
  if (kind === "method")
    return { ...place, text: `${row.to}${SEPARATOR_OF_KEY_AND_VALUE}${row.name}`, newNameAt: 0 };
  const key = `${row.name}${SEPARATOR_OF_KEY_AND_VALUE}`;
  return { ...place, text: `${key}${row.to}`, newNameAt: key.length };
}

type PlaceReferred =
  Readonly<{ kind: "place"; named: NamedPlace }> | Readonly<{ kind: "stranger"; where: string }>;

function placeOfReference(
  { root, project }: ProjectOfRepository,
  reference: NodeHandle,
  name: string,
): PlaceReferred[] {
  const node = reference.resolve(project);
  // unobservable: types: the language service shows every place it finds, in a program it built from the files on disk
  if (node === undefined) return [{ kind: "stranger", where: "a place the language service could not show" }];
  const path = relative(root, node.getSourceFile().fileName);
  if (!isIdentifier(node) || path.split("/").includes(FOLDER_OF_DEPENDENCIES)) {
    return [{ kind: "stranger", where: path }];
  }
  return node.text === name ? [{ kind: "place", named: { path, identifier: node } }] : [];
}

function isEntryOfAnotherField(repository: ProjectOfRepository, entry: ReferencedSymbolEntry): boolean {
  const definition = entry.definition.resolve(repository.project);
  return definition !== undefined && kindOfDeclarationOf(definition) === "field";
}

export function placesReferredBy(
  repository: ProjectOfRepository,
  declaration: Identifier,
  kind: KindOfDeclaration,
): Readonly<{ places: NamedPlace[]; strangers: string[] }> {
  const referred = repository.project.languageService
    .getReferencedSymbolsForNode(declaration, declaration.getStart())
    .filter((entry) => kind !== "binding" || !isEntryOfAnotherField(repository, entry))
    .flatMap((entry) => entry.references)
    .flatMap((reference) => placeOfReference(repository, reference, declaration.text));
  return {
    places: referred.flatMap((place) => (place.kind === "place" ? [place.named] : [])),
    strangers: referred.flatMap((place) => (place.kind === "stranger" ? [place.where] : [])),
  };
}

type DeclarationOfRow = Readonly<{ kind: "found"; declaration: Identifier; of: KindOfDeclaration }>;

function declarationOfRow(
  repository: ProjectOfRepository,
  row: RowOfTable,
  rows: readonly RowOfTable[],
): DeclarationOfRow | RenameOfRow {
  const sourceFile = repository.project.program.getSourceFile(join(repository.root, row.file));
  if (sourceFile === undefined) return refuseRow(row, "the file is not a source file of the repository");
  const holders = [...new Set([row.within, holderAfterTable(row, rows)])];
  const declarations = holders.flatMap((holder) => declarationsNamed(sourceFile, row.name, holder));
  const ofCode = holders.flatMap((holder) => declarationsOfCodeNamed(sourceFile, row.name, holder));
  const renamed = holders.flatMap((holder) => declarationsNamed(sourceFile, row.to, holder));
  if (ofCode.length === 0 && renamed.length === 1) return { kind: "applied" };
  const [declaration, ...others] = ofCode;
  const kind = declaration === undefined ? undefined : kindOfDeclarationNamed(declaration);
  if (declaration === undefined || kind === undefined || kind === "field") {
    return declarations.length === 0
      ? refuseRow(row, "no declaration of the name was found there")
      : refuseRow(row, "a field may be written outside the code, in a log or a file: it is kept");
  }
  if (others.length > 0) return refuseRow(row, "more than one declaration of the name was found there");
  return { kind: "found", declaration, of: kind };
}

export function renameOfRow(
  repository: ProjectOfRepository,
  row: RowOfTable,
  rows: readonly RowOfTable[],
): RenameOfRow {
  const found = declarationOfRow(repository, row, rows);
  if (found.kind !== "found") return found;
  const { declaration, of: kind } = found;
  const { places, strangers } = placesReferredBy(repository, declaration, kind);
  if (strangers.length > 0)
    return refuseRow(row, `it is also reached where it is no name of code, in ${strangers.join(", ")}`);
  const fields = places.filter((named) => !isPlaceTaken(kind, placeOfName(named.identifier)));
  if (fields.length > 0)
    return refuseRow(row, `it also names a field, at ${fields.map(describePlace).join(", ")}`);
  const edits = places.map((named) => editOfPlace(row, kind, named));
  const uniqueEdits = new Map(edits.map((edit) => [`${edit.path}:${edit.start}`, edit]));
  return { kind: "edits", edits: [...uniqueEdits.values()] };
}
