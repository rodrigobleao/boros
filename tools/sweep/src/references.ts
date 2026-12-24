import { join, relative } from "node:path";
import { type Identifier, isIdentifier } from "typescript/ast";
import type { NodeHandle, ReferencedSymbolEntry } from "typescript/sync";
import {
  declarationsNamed,
  declarationsOfCodeNamed,
  type KindOfDeclaration,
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

type PlacesReferred = Readonly<{ places: NamedPlace[]; strangers: string[] }>;

type PlaceOrStranger = NamedPlace | string | undefined;

function placeOfReference(
  { root, project }: ProjectOfRepository,
  reference: NodeHandle,
  name: string,
): PlaceOrStranger {
  const node = reference.resolve(project);
  // unobservable: types: the language service shows every place it finds, in a program it built from the files on disk
  if (node === undefined) return "a place the language service could not show";
  const path = relative(root, node.getSourceFile().fileName);
  if (!isIdentifier(node) || path.split("/").includes(FOLDER_OF_DEPENDENCIES)) {
    return path;
  }
  return node.text === name ? { path, identifier: node } : undefined;
}

function isEntryOfAnotherField(repository: ProjectOfRepository, entry: ReferencedSymbolEntry): boolean {
  const definition = entry.definition.resolve(repository.project);
  return definition !== undefined && kindOfDeclarationOf(definition) === "field";
}

export function placesReferredBy(
  repository: ProjectOfRepository,
  declaration: Identifier,
  kind: KindOfDeclaration,
): PlacesReferred {
  const referred = repository.project.languageService
    // unobservable: types: the language service finds the references of the node it is handed, and its type asks for a position it leaves aside
    .getReferencedSymbolsForNode(declaration, declaration.getStart())
    .filter((entry) => kind !== "binding" || !isEntryOfAnotherField(repository, entry))
    .flatMap((entry) => entry.references)
    .map((reference) => placeOfReference(repository, reference, declaration.text));
  return {
    places: referred.filter((one): one is NamedPlace => typeof one === "object"),
    strangers: referred.filter((one): one is string => typeof one === "string"),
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
  if (declaration === undefined) {
    return declarations.length === 0
      ? refuseRow(row, "no declaration of the name was found there")
      : refuseRow(row, "a field may be written outside the code, in a log or a file: it is kept");
  }
  if (others.length > 0) return refuseRow(row, "more than one declaration of the name was found there");
  return { kind: "found", declaration: declaration.identifier, of: declaration.kind };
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
  const uniqueEdits = new Map(edits.map((edit) => [JSON.stringify([edit.path, edit.start]), edit]));
  return { kind: "edits", edits: [...uniqueEdits.values()] };
}
