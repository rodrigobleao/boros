import { describe, expect, it } from "vitest";
import { THREAT_MODEL_PATH, threatModelProofFindings } from "../threat-model-proofs.ts";

const GIVEN = {
  paths: [
    "packages/adapters/runtime-claude/src/smoke.ts",
    "packages/kernel/src/plan/tests/risk.test.ts",
    "tools/mutation/src/cli.ts",
    "pnpm-workspace.yaml",
  ],
  jobsOfEachWorkflow: { verify: ["verify", "key-scan"], dependencies: ["dependencies"] },
};

function threatModelWith(...proofs: string[]): string {
  const rows = proofs.map((proof, index) => `| ${index + 1}   | A threat | A control | ${proof} |`);
  return [
    "# Threat model",
    "",
    "| #   | Threat | Control | Proof |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

function missingIn(...proofs: string[]): string[] {
  return threatModelProofFindings(threatModelWith(...proofs), GIVEN).map((finding) => finding.problem);
}

describe("a proof of the threat model", () => {
  it("passes when every file, folder, workflow and job it names is there", () => {
    const proofs = [
      "`runtime-claude/src/smoke.ts`, against the real service; `risk.test.ts`",
      "`tools/mutation`, with a real test runner; `mutation/src`",
      "`pnpm-workspace.yaml`; the workflow `dependencies`",
      "The job `key-scan` of the workflow `verify`",
      "A real run, in the measurements",
    ];
    expect(threatModelProofFindings(threatModelWith(...proofs), GIVEN)).toEqual([]);
  });

  it("is refused for each name that is not there, with its line and its threat", () => {
    const findings = threatModelProofFindings(
      threatModelWith("`risk.test.ts`", "`gone.test.ts` and `lost.ts`"),
      GIVEN,
    );
    expect(findings).toEqual([
      {
        rule: "boros/threat-model-proof",
        where: `${THREAT_MODEL_PATH}:6`,
        problem: "`gone.test.ts` is given as the proof of threat 2 and is not there.",
        fix: "Name the test, the check or the workflow as the repository has it, or say in the row that the line has no proof.",
      },
      {
        rule: "boros/threat-model-proof",
        where: `${THREAT_MODEL_PATH}:6`,
        problem: "`lost.ts` is given as the proof of threat 2 and is not there.",
        fix: "Name the test, the check or the workflow as the repository has it, or say in the row that the line has no proof.",
      },
    ]);
  });

  it("names a file by its whole name, and a folder by whole parts of its path", () => {
    expect(missingIn("`isk.test.ts`", "`smoke`", "`mutation/sr`", "`ools/mutation`", "`tools/mut`")).toEqual([
      "`isk.test.ts` is given as the proof of threat 1 and is not there.",
      "`smoke` is given as the proof of threat 2 and is not there.",
      "`mutation/sr` is given as the proof of threat 3 and is not there.",
      "`ools/mutation` is given as the proof of threat 4 and is not there.",
      "`tools/mut` is given as the proof of threat 5 and is not there.",
    ]);
  });

  it("names a workflow and a job of a workflow that are there", () => {
    expect(
      missingIn(
        "the workflow `release`",
        "the job `publish` of the workflow `verify`",
        "the job `key-scan` of the workflow `release`",
        "the job `key-scan`",
        "the workflow `verify.yml`",
        "the job `key-scan`, and the checks of the workflow `verify`",
      ),
    ).toEqual([
      "`release` is given as the proof of threat 1 and is not there.",
      "`publish` is given as the proof of threat 2 and is not there.",
      "`key-scan` is given as the proof of threat 3 and is not there.",
      "`release` is given as the proof of threat 3 and is not there.",
      "`key-scan` is given as the proof of threat 4 and is not there.",
      "`verify.yml` is given as the proof of threat 5 and is not there.",
      "`key-scan` is given as the proof of threat 6 and is not there.",
    ]);
    expect(missingIn("the workflow `toString`")).toEqual([
      "`toString` is given as the proof of threat 1 and is not there.",
    ]);
  });

  it("is only the column of proofs, of a table that has one", () => {
    const text = [
      "| #   | Threat           | Proof           |",
      "| --- | ---------------- | --------------- |",
      "| 1   | `gone-a.test.ts` | `risk.test.ts`  |",
      "A line | that is | no row | `gone-f.ts` |",
      "",
      "| Asset | What would be the harm | Who        |",
      "| ----- | ---------------------- | ---------- |",
      "| One   | `gone-b.test.ts`       | `gone-c.ts` |",
      "A line | that is | `gone-d.ts` |",
      "",
      "| Proof | #   |",
      "| `gone-e.ts` | 5 |",
    ].join("\n");
    expect(threatModelProofFindings(text, GIVEN).map((finding) => finding.problem)).toEqual([
      "`gone-e.ts` is given as the proof of threat 5 and is not there.",
    ]);
  });
});
