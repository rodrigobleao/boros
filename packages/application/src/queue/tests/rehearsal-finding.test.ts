import { GateNameSchema, MAX_GATE_NAME_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { GateEvidence } from "../../gates/gate-runner.ts";
import { type Finding, FindingSchema, MAX_SAID_CHARS, publicOf } from "../../installation/checkup.ts";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import { NOTHING_LEFT } from "../../testing/rehearsals.ts";
import type { CleaningOfRehearsal, MissingForRehearsal, Rehearsal } from "../rehearsal.ts";
import { findingOfRehearsal } from "../rehearsal-finding.ts";

const ABOUT = { name: "rehearsal of the gates", project: "shop" };
const PRINTED = "cannot open /Users/ana/shop/lib: 1 failed";
const LEFT: Extract<CleaningOfRehearsal, { kind: "left_behind" }> = {
  kind: "left_behind",
  why: `git holds ${PRINTED}`,
};

const OF_THE_INSTALLATION =
  "The trunk passed its gates to become the trunk, so this speaks of the installation and not of any work.";
const WHEN_FAILED = `${OF_THE_INSTALLATION} Read what the command printed, look at the programs and the environment that it needs on this machine and at what holds it, then rehearse again.`;
const WHEN_COULD_NOT_RUN = `${OF_THE_INSTALLATION} No stream gets past its gates while this lasts. Look at the isolation of the policy, at what the sandbox refused and at what changed last in this installation, then rehearse again.`;
const WHEN_NOT_READY =
  "No stream gets past its gates while this lasts. Mend what the reason names, then rehearse again.";
const WHEN_LEFT_BEHIND =
  "The next rehearsal starts by clearing what this one left: ask for it again once what held it is gone.";

function told(rehearsal: Rehearsal): Finding {
  const finding = findingOfRehearsal(rehearsal, TEST_PROJECT);
  expect(FindingSchema.parse(finding)).toEqual(finding);
  return finding;
}

function refusedWith(evidence: GateEvidence, cleaning: CleaningOfRehearsal = NOTHING_LEFT) {
  return { kind: "command_did_not_pass", part: "gates", evidence, cleaning } as const;
}

const FAILED: GateEvidence = {
  kind: "failed",
  gate: "tests",
  ending: { kind: "exited", exitCode: 1 },
  firstLines: PRINTED,
};

describe("the finding of a rehearsal", () => {
  it("is ok when everything passed, and absent when there was nothing to rehearse", () => {
    expect(told({ kind: "passed", cleaning: NOTHING_LEFT })).toStrictEqual({
      ...ABOUT,
      status: "ok",
      seen: "The setup and the gates of the project passed on its trunk.",
    });
    expect(told({ kind: "nothing_to_rehearse" })).toStrictEqual({
      ...ABOUT,
      status: "absent",
      seen: "The project names no setup and no gate, so there is nothing to rehearse.",
    });
  });

  it("names a gate that failed and its exit code, and keeps what it printed for this machine", () => {
    expect(told(refusedWith(FAILED))).toStrictEqual({
      ...ABOUT,
      status: "wrong",
      seen: 'The gate "tests" ran on the trunk and failed: it ended with exit code 1.',
      advice: WHEN_FAILED,
      said: `The first lines that it printed:\n${PRINTED}`,
    });
  });

  it("names a command of the setup that could not run, and quotes what the sandbox refused", () => {
    const evidence: GateEvidence = {
      kind: "could_not_run",
      gate: "install",
      ending: { kind: "never_started", why: "spawn pnpm ENOENT" },
      firstLines: PRINTED,
      refusals: ["Operation not permitted", "Permission denied"],
    };
    expect(told({ ...refusedWith(evidence), part: "setup" })).toStrictEqual({
      ...ABOUT,
      status: "wrong",
      seen: 'The setup command "install" could not run on the trunk: it never started, so it has no exit code.',
      advice: WHEN_COULD_NOT_RUN,
      said: [
        "Why it never started:",
        "spawn pnpm ENOENT",
        "The first lines that it printed:",
        PRINTED,
        "Lines of its output that name a refusal:",
        "Operation not permitted",
        "Permission denied",
      ].join("\n"),
    });
  });

  it("says how a command ended that has no exit code, and holds nothing said when it printed nothing", () => {
    const silent = { kind: "failed", gate: "tests", firstLines: "" } as const;
    const timedOut = told(refusedWith({ ...silent, ending: { kind: "timed_out" } }));
    expect(timedOut.seen).toBe(
      'The gate "tests" ran on the trunk and failed: it was ended at its time limit, with no exit code.',
    );
    expect(timedOut).not.toHaveProperty("said");
  });

  it.each([
    [null, "a signal ended it, with no exit code"],
    [137, "a signal ended it, with exit code 137"],
  ])(
    "says of a command that a signal ended with %s what its evidence says, that it ran or that it could not",
    (exitCode, how) => {
      const aborted = { gate: "tests", ending: { kind: "signalled", exitCode }, firstLines: "" } as const;
      expect(told(refusedWith({ ...aborted, kind: "failed" }))).toStrictEqual({
        ...ABOUT,
        status: "wrong",
        seen: `The gate "tests" ran on the trunk and failed: ${how}.`,
        advice: WHEN_FAILED,
      });
      expect(told(refusedWith({ ...aborted, kind: "could_not_run" }))).toStrictEqual({
        ...ABOUT,
        status: "wrong",
        seen: `The gate "tests" could not run on the trunk: ${how}.`,
        advice: WHEN_COULD_NOT_RUN,
      });
    },
  );

  it("still names a command whose evidence could not be read, and does not say whether it could run", () => {
    const left = {
      part: "setup",
      outcome: { kind: "failed", gate: "install", detail: PRINTED },
      why: "The result cannot be read.",
    } as const;
    expect(told({ kind: "command_left_no_evidence", ...left, cleaning: NOTHING_LEFT })).toStrictEqual({
      ...ABOUT,
      status: "wrong",
      seen: 'The setup command "install" did not pass on the trunk, and whether it could run is not known: its evidence could not be read.',
      advice: WHEN_FAILED,
      said: `The end of what it printed:\n${PRINTED}\nWhy there is no evidence:\nThe result cannot be read.`,
    });

    const outcome = { ...left.outcome, kind: "could_not_run" } as const;
    expect(
      told({ kind: "command_left_no_evidence", ...left, outcome, cleaning: NOTHING_LEFT }),
    ).toStrictEqual({
      ...ABOUT,
      status: "wrong",
      seen: 'The setup command "install" did not pass on the trunk, and whether it could run is not known: its evidence could not be read.',
      advice: WHEN_FAILED,
      said: `How it ended, and the start of what it printed:\n${PRINTED}\nWhy there is no evidence:\nThe result cannot be read.`,
    });
  });

  const missing: [MissingForRehearsal, string][] = [
    ["clean start", "What an earlier rehearsal left could not be cleared, so nothing was rehearsed."],
    ["workspace", "No workspace of the trunk could be made, so nothing was rehearsed."],
    ["candidate", "The workspace of the trunk gave no candidate, so no gate was rehearsed."],
    [
      "container",
      "The container that the project names for its gates could not be run, so no gate was rehearsed.",
    ],
    ["round", "The commands of the project could not be started on its trunk."],
  ];
  it.each(missing)("is wrong when the %s could not be made ready, with the reason", (what, seen) => {
    expect(
      told({ kind: "not_made_ready", missing: what, why: PRINTED, cleaning: NOTHING_LEFT }),
    ).toStrictEqual({
      ...ABOUT,
      status: "wrong",
      seen,
      advice: WHEN_NOT_READY,
      said: `The reason:\n${PRINTED}`,
    });
  });

  it("only warns of one that was cut short or stopped, blames no gate and says to ask again", () => {
    expect(told({ kind: "cut_short", why: PRINTED, cleaning: NOTHING_LEFT })).toStrictEqual({
      ...ABOUT,
      status: "warn",
      seen: "The rehearsal was cut short before its commands ended, as when a boros that starts ends what no stream waits for. That says nothing of any gate.",
      advice: "Ask for the rehearsal again.",
      said: `The reason:\n${PRINTED}`,
    });
    expect(told({ kind: "stopped", cleaning: NOTHING_LEFT })).toStrictEqual({
      ...ABOUT,
      status: "warn",
      seen: "The rehearsal was told to stop before its commands ended. That says nothing of the installation.",
      advice: "Ask for the rehearsal again.",
    });
  });

  it("warns of a project that was not begun when the order to stop came, and says to ask again", () => {
    expect(told({ kind: "not_begun" })).toStrictEqual({
      ...ABOUT,
      status: "warn",
      seen: "The rehearsal was told to stop before it came to this project, so nothing of the project was rehearsed.",
      advice: "Ask for the rehearsal again.",
    });
  });

  it("tells what was left behind beside what was found, and warns of it when everything passed", () => {
    expect(told(refusedWith(FAILED, LEFT))).toStrictEqual({
      ...ABOUT,
      status: "wrong",
      seen: 'The gate "tests" ran on the trunk and failed: it ended with exit code 1. What the rehearsal made could not all be taken away.',
      advice: `${WHEN_FAILED} ${WHEN_LEFT_BEHIND}`,
      said: `The first lines that it printed:\n${PRINTED}\nWhy something was left behind:\n${LEFT.why}`,
    });
    expect(told({ kind: "passed", cleaning: LEFT })).toStrictEqual({
      ...ABOUT,
      status: "warn",
      seen: "The setup and the gates of the project passed on its trunk. What the rehearsal made could not all be taken away.",
      advice: WHEN_LEFT_BEHIND,
      said: `Why something was left behind:\n${LEFT.why}`,
    });
  });
});

describe("the size of the finding of a rehearsal", () => {
  const HEADING = "The first lines that it printed:\n";

  it.each([
    ["one character under the limit", MAX_SAID_CHARS - 1, MAX_SAID_CHARS - 1],
    ["on the limit", MAX_SAID_CHARS, MAX_SAID_CHARS],
    ["one character over the limit", MAX_SAID_CHARS + 1, MAX_SAID_CHARS],
  ])("keeps the start of what was printed when that is %s", (_, chars, kept) => {
    const firstLines = "x".repeat(chars - HEADING.length);
    const { said } = told(refusedWith({ ...FAILED, firstLines }));
    expect(said).toBe(`${HEADING}${firstLines}`.slice(0, kept));
  });

  it("has room for each part when all are long, and gives what a short one leaves to the ones before it", () => {
    const long = "x".repeat(MAX_SAID_CHARS);
    const { said: allLong = "" } = told(
      refusedWith({ ...FAILED, firstLines: long, refusals: [long] }, { ...LEFT, why: long }),
    );
    expect(allLong).toHaveLength(MAX_SAID_CHARS);
    const [printed = "", refused = "", left = ""] = allLong.split(/\n(?=[A-Z])/);
    expect(printed).toMatch(/^The first lines that it printed:\nx{600,}$/);
    expect(refused).toMatch(/^Lines of its output that name a refusal:\nx{600,}$/);
    expect(left).toMatch(/^Why something was left behind:\nx{600,}$/);

    const refusals = ["Operation not permitted"];
    const { said: oneLong = "" } = told(refusedWith({ ...FAILED, firstLines: long, refusals }));
    expect(oneLong).toHaveLength(MAX_SAID_CHARS);
    expect(oneLong).toMatch(/x\nLines of its output that name a refusal:\nOperation not permitted$/);
  });

  it("holds the longest name of a gate, with everything else that may be told beside it", () => {
    const gate = GateNameSchema.parse("g".repeat(MAX_GATE_NAME_CHARS));
    const outcome = { kind: "failed", gate, detail: "" } as const;
    const untold = { kind: "command_left_no_evidence", part: "setup", outcome, why: "" } as const;
    expect(told({ ...untold, cleaning: LEFT }).seen).toContain(gate);
    expect(told(refusedWith({ ...FAILED, kind: "could_not_run", gate }, LEFT)).seen).toContain(gate);
  });
});

describe("the finding of a rehearsal that leaves the machine", () => {
  const { kind: _kind, ...left } = refusedWith({ ...FAILED, refusals: [PRINTED] }, LEFT);
  const answers: Rehearsal[] = [
    { kind: "nothing_to_rehearse" },
    { kind: "not_begun" },
    { kind: "passed", cleaning: LEFT },
    { kind: "command_did_not_pass", ...left },
    refusedWith({
      kind: "could_not_run",
      gate: "tests",
      ending: { kind: "never_started", why: PRINTED },
      firstLines: PRINTED,
    }),
    {
      kind: "command_left_no_evidence",
      part: "gates",
      outcome: { kind: "failed", gate: "tests", detail: PRINTED },
      why: PRINTED,
      cleaning: LEFT,
    },
    { kind: "not_made_ready", missing: "round", why: PRINTED, cleaning: LEFT },
    { kind: "cut_short", why: PRINTED, cleaning: LEFT },
    { kind: "stopped", cleaning: LEFT },
  ];

  it.each(answers)("holds nothing that was printed and no path, when it is of $kind", (answer) => {
    const outside = JSON.stringify(publicOf(told(answer)));
    expect(outside).not.toContain("1 failed");
    expect(outside).not.toContain("/Users");
    expect(outside).toContain('"project":"shop"');
  });
});
