import { describeRow, type RowOfTable } from "@boros/mutation/proof/table.ts";
import type { NodeHandle, Project, ReferencedSymbolEntry } from "typescript/sync";
import { afterEach, describe, expect, it } from "vitest";
import { type ProjectOfRepository, withProjectOfRepository } from "../project.ts";
import { renameOfRow } from "../references.ts";
import { type FixtureRepository, writeFixtureRepository } from "../testing/fixture-repository.ts";

const fixtures: FixtureRepository[] = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.remove();
});

function handleThatShowsNothing(handle: NodeHandle): NodeHandle {
  return new Proxy(handle, {
    get: (target, key) => (key === "resolve" ? () => undefined : Reflect.get(target, key)),
  });
}

function entryWhosePlacesCannotBeShown(entry: ReferencedSymbolEntry): ReferencedSymbolEntry {
  return { ...entry, references: entry.references.map(handleThatShowsNothing) };
}

function projectThatCannotShowItsReferences(project: Project): Project {
  const { languageService } = project;
  const blindService = new Proxy(languageService, {
    get: (target, key) =>
      key === "getReferencedSymbolsForNode"
        ? (...found: Parameters<typeof languageService.getReferencedSymbolsForNode>) =>
            target.getReferencedSymbolsForNode(...found).map(entryWhosePlacesCannotBeShown)
        : Reflect.get(target, key),
  });
  return new Proxy(project, {
    get: (target, key) => (key === "languageService" ? blindService : Reflect.get(target, key)),
  });
}

describe("the places a name is referred from", () => {
  it("refuse the row when the language service finds a place it cannot show", () => {
    const fixture = writeFixtureRepository({
      "packages/a/src/one.ts":
        'export function clip(text: string): string {\n  return text;\n}\n\nexport const shown = clip("a");\n',
    });
    fixtures.push(fixture);
    const row: RowOfTable = { file: "packages/a/src/one.ts", name: "clip", to: "cutText" };

    const rename = withProjectOfRepository(fixture.root, ({ root, project }: ProjectOfRepository) =>
      renameOfRow({ root, project: projectThatCannotShowItsReferences(project) }, row, [row]),
    );

    expect(rename).toEqual({
      kind: "refused",
      reason: `${describeRow(row)}: it is also reached where it is no name of code, in a place the language service could not show, a place the language service could not show`,
    });
  });
});
