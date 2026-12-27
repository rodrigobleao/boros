import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { FILES_OF_EACH_BRIEF } from "@boros/application";
import { describe, expect, it } from "vitest";
import { findFilesWithWordsBehind } from "./testing/words-of-briefs.ts";

const REPOSITORY = join(import.meta.dirname, "..", "..", "..");
const inRepository = (path: string) => join(REPOSITORY, path);
const inApplication = (name: string) => `packages/application/src/${name}.ts`;
const FOLDER_OF_STEP_TEXTS = "packages/cli/skills";

const ASKERS: Readonly<Record<keyof typeof FILES_OF_EACH_BRIEF, string>> = {
  review: "carry-out-review",
  implement: "carry-out-run",
  plan: "carry-out-planning",
  replan: "carry-out-replanning",
  diagnose: "carry-out-diagnosis",
  propose: "propose",
};

const SAY_ONLY_WHAT_BECAME_OF_WORK = [
  "ask-runtime",
  "carry-out-gates",
  "carry-out-planning",
  "handle-command",
  "history",
  "log",
].map(inApplication);

const filesWithWordsAskedBy = (asker: string) => findFilesWithWordsBehind(REPOSITORY, inApplication(asker));

describe("the files that make each brief", () => {
  it.each(Object.entries(FILES_OF_EACH_BRIEF))("are all in the repository: %s", (_brief, files) => {
    expect(files.filter((file) => !existsSync(inRepository(file)))).toEqual([]);
  });

  it("have every step text among them", () => {
    const stepTexts = readdirSync(inRepository(FOLDER_OF_STEP_TEXTS));
    const named: readonly string[] = Object.values(FILES_OF_EACH_BRIEF).flat();
    expect(stepTexts).toContain("review.md");
    expect(stepTexts.filter((name) => !named.includes(`${FOLDER_OF_STEP_TEXTS}/${name}`))).toEqual([]);
  });

  it.each(Object.entries(FILES_OF_EACH_BRIEF))(
    "have among them every file whose words the brief may say: %s",
    (brief, files) => {
      const asker = Object.entries(ASKERS).find(([work]) => work === brief)?.[1] ?? "";
      const known = [...files, ...SAY_ONLY_WHAT_BECAME_OF_WORK];
      expect(filesWithWordsAskedBy(asker).filter((file) => !known.includes(file))).toEqual([]);
    },
  );

  it("leave out no file that none of them reaches", () => {
    const reached = new Set(Object.values(ASKERS).flatMap(filesWithWordsAskedBy));
    expect(SAY_ONLY_WHAT_BECAME_OF_WORK.filter((file) => !reached.has(file))).toEqual([]);
  });
});
