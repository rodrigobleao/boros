import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { documentFindings } from "../documents.ts";
import { everyFileFindings } from "../every-file.ts";
import { listMessagesOfCommitsOfHead } from "../git-commits.ts";
import { listPathsGitDoesNotIgnore } from "../git-paths.ts";
import { languageFindings } from "../language.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..");

function thisRepository(): { root: string; paths: string[] } {
  return { root: REPOSITORY_ROOT, paths: listPathsGitDoesNotIgnore(REPOSITORY_ROOT) };
}

describe("this repository", () => {
  it("has documents that name only what is in it", () => {
    expect(documentFindings(thisRepository())).toEqual([]);
  });

  it("holds the rules for every file, the packages and what their files import", () => {
    expect(everyFileFindings(thisRepository())).toEqual([]);
  });

  it("is in English, and so are the messages of its commits", () => {
    expect(languageFindings(thisRepository(), listMessagesOfCommitsOfHead(REPOSITORY_ROOT))).toEqual([]);
  });
});
