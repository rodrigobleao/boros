import { describe, expect, it } from "vitest";
import { type JobOfWorkflow, jobs } from "../../testing/verify-workflow.ts";
import { pasted } from "../../testing/workflows.ts";
import { expressionsIn, textsOfDocument } from "../workflow-shape.ts";

type MachineOfJob = Pick<JobOfWorkflow, "runs-on" | "strategy">;

const NAMES_MACOS = /macos/i;
const NAMES_ANOTHER_SYSTEM = /ubuntu|linux|windows/i;
const NAMES_THE_MATRIX = /\bmatrix\b/;
const ONLY_A_VALUE_OF_THE_MATRIX = /^matrix\.[\w.-]+$/;

function textsThatNameTheMachine(job: MachineOfJob): string[] {
  const asked = textsOfDocument(job["runs-on"]);
  const isFromMatrix = asked.flatMap(expressionsIn).some((expression) => NAMES_THE_MATRIX.test(expression));
  return isFromMatrix ? [...asked, ...textsOfDocument(job.strategy?.matrix)] : asked;
}

function canRunOnMacos(job: MachineOfJob): boolean {
  const texts = textsThatNameTheMachine(job);
  const isLeftOpen = texts
    .flatMap(expressionsIn)
    .some((expression) => !ONLY_A_VALUE_OF_THE_MATRIX.test(expression));
  const isAnotherSystem = texts.some((text) => NAMES_ANOTHER_SYSTEM.test(text));
  return isLeftOpen || !isAnotherSystem || texts.some((text) => NAMES_MACOS.test(text));
}

const FROM_THE_MATRIX = pasted("matrix.os");

describe("the machines of the workflow verify, which every stream and every push to the trunk waits for", () => {
  it("are none of macOS, since the forge often has none to give and a finished change would wait for it", () => {
    const keys = Object.entries(jobs).flatMap(([key, job]) => (canRunOnMacos(job) ? [key] : []));

    expect(keys).toEqual([]);
  });

  it.each<[string, MachineOfJob]>([
    ["a name", { "runs-on": "macos-latest" }],
    ["a list of labels", { "runs-on": ["self-hosted", "macOS", "ARM64"] }],
    ["the label of an object", { "runs-on": { group: "large", labels: "macos-15-xlarge" } }],
    ["the labels of an object", { "runs-on": { group: "large", labels: ["x64", "macos-15"] } }],
    ["the group of an object", { "runs-on": { group: "macos-machines", labels: "ubuntu-latest" } }],
    [
      "a list of the matrix",
      { "runs-on": FROM_THE_MATRIX, strategy: { matrix: { os: ["ubuntu-latest", "macos-latest"] } } },
    ],
    [
      "an addition to the matrix",
      {
        "runs-on": FROM_THE_MATRIX,
        strategy: { matrix: { os: ["ubuntu-latest"], include: [{ os: "macos-latest" }] } },
      },
    ],
    [
      "an object of the matrix, for a label among others",
      {
        "runs-on": ["self-hosted", pasted("matrix.machine.label")],
        strategy: { matrix: { machine: [{ label: "linux" }, { label: "macOS" }] } },
      },
    ],
    [
      "one side of a condition",
      { "runs-on": pasted("github.ref == 'refs/heads/main' && 'macos-latest' || 'ubuntu-latest'") },
    ],
  ])("would be seen to be of macOS by %s", (_, job) => {
    expect(canRunOnMacos(job)).toBe(true);
  });

  it.each<[string, MachineOfJob]>([
    ["a variable of the repository", { "runs-on": pasted("vars.MACHINE") }],
    ["another job, beside a label", { "runs-on": ["ubuntu-latest", pasted("needs.choose.outputs.label")] }],
    [
      "another job, by the matrix",
      {
        "runs-on": FROM_THE_MATRIX,
        strategy: { matrix: { os: ["ubuntu-latest", pasted("needs.choose.outputs.os")] } },
      },
    ],
    ["a group whose name says no system", { "runs-on": { group: "large" } }],
    ["nothing at all", { "runs-on": undefined }],
  ])("are taken for macOS when the file leaves the system to %s", (_, job) => {
    expect(canRunOnMacos(job)).toBe(true);
  });

  it.each<[string, MachineOfJob]>([
    ["a name", { "runs-on": "ubuntu-latest" }],
    ["a list of labels", { "runs-on": ["self-hosted", "linux", "x64"] }],
    ["an object", { "runs-on": { group: "large", labels: ["ubuntu-24.04"] } }],
    [
      "the matrix",
      { "runs-on": FROM_THE_MATRIX, strategy: { matrix: { os: ["ubuntu-latest", "windows-latest"] } } },
    ],
    [
      "a name, beside a matrix that chooses no machine",
      { "runs-on": "ubuntu-latest", strategy: { matrix: { target: ["macos-arm64"] } } },
    ],
  ])("are not taken for macOS when another system is named by %s", (_, job) => {
    expect(canRunOnMacos(job)).toBe(false);
  });
});
