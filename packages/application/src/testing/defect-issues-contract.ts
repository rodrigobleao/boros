import { CommitIdSchema, type Finding, type Place, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { DefectIssues, DefectsInTrunk } from "../defect-issue.ts";
import type { ProjectConfig } from "../project.ts";

export type HeldDefectIssue = {
  readonly place: Place;
  readonly title: string;
  readonly text: string;
  readonly labels: readonly string[];
};

export type DefectIssuesUnderTest = {
  readonly defectIssues: DefectIssues;
  readonly project: ProjectConfig;
  readonly projectWithoutIssues: ProjectConfig;
  held(): readonly HeldDefectIssue[];
  refuse(): void;
  restore(): void;
};

const PRICE: Finding = {
  path: "src/price.ts",
  line: 12,
  problem: "A price of zero is refused.",
  evidence: "priceOf(0) throws, and the request says that a book may be free.",
};
const MAPS: Finding = {
  path: "src/maps.ts",
  problem: "The maps are never listed.",
  evidence: "No route names listMaps.",
};

function defectsOf(stream: string, findings: readonly Finding[] = [PRICE, MAPS]): DefectsInTrunk {
  return {
    stream: StreamIdSchema.parse(stream),
    commit: CommitIdSchema.parse("a".repeat(40)),
    tier: "T3",
    readBy: { runtime: "claude", model: "another-model" },
    findings,
  };
}

export function describeDefectIssues(
  name: string,
  make: () => DefectIssuesUnderTest | Promise<DefectIssuesUnderTest>,
): void {
  describe(`${name}, as the place where defects in the trunk are told`, () => {
    it("opens one issue that holds the findings, the commit and the stream, and answers where it is seen", async () => {
      const { defectIssues, project, held } = await make();
      const place = await defectIssues.openDefectIssue(project, defectsOf("books"));

      expect(held()).toHaveLength(1);
      const [issue] = held();
      expect(issue?.place).toStrictEqual(place);
      expect(issue?.title).toContain("books");
      for (const part of [
        "books",
        "a".repeat(40),
        "T3",
        "claude another-model",
        "src/price.ts:12",
        PRICE.problem,
        PRICE.evidence,
        MAPS.path,
        MAPS.problem,
        MAPS.evidence,
      ]) {
        expect(issue?.text).toContain(part);
      }
    });

    it("puts no label on the issue, so that it is no request for work", async () => {
      const { defectIssues, project, held } = await make();
      await defectIssues.openDefectIssue(project, defectsOf("books"));
      expect(held().map(({ labels }) => labels)).toStrictEqual([[]]);
    });

    it("finds the issue of the stream when asked again, as after a crash, and leaves it as it was", async () => {
      const { defectIssues, project, held } = await make();
      const place = await defectIssues.openDefectIssue(project, defectsOf("books"));
      const opened = held();

      expect(await defectIssues.openDefectIssue(project, defectsOf("books"))).toStrictEqual(place);
      expect(await defectIssues.openDefectIssue(project, defectsOf("books", [MAPS]))).toStrictEqual(place);
      expect(held()).toStrictEqual(opened);
      expect(held()).toHaveLength(1);
    });

    it("opens one issue for each stream, also when the name of one starts like the name of another", async () => {
      const { defectIssues, project, held } = await make();
      const longer = await defectIssues.openDefectIssue(project, defectsOf("books-2"));
      const shorter = await defectIssues.openDefectIssue(project, defectsOf("books"));

      expect(shorter).not.toStrictEqual(longer);
      expect(held().map(({ place }) => place)).toStrictEqual([longer, shorter]);
    });

    it("opens nothing for a project that names no issues", async () => {
      const { defectIssues, projectWithoutIssues, held } = await make();
      expect(await defectIssues.openDefectIssue(projectWithoutIssues, defectsOf("books"))).toBeUndefined();
      expect(held()).toEqual([]);
    });

    it("fails while the forge refuses, and opens the issue when asked again after that", async () => {
      const { defectIssues, project, held, refuse, restore } = await make();
      refuse();
      await expect(defectIssues.openDefectIssue(project, defectsOf("books"))).rejects.toThrow();
      expect(held()).toEqual([]);

      restore();
      const place = await defectIssues.openDefectIssue(project, defectsOf("books"));
      expect(held().map((issue) => issue.place)).toStrictEqual([place]);
    });
  });
}
