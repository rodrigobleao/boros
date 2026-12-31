import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { RUN_VERDICT_JSON_SCHEMA, RunVerdictSchema } from "../../runs/run-answer.ts";
import { runRequest } from "../../testing/runtime-contract.ts";
import {
  BriefSchema,
  MAX_ENDING_CHARS,
  REVIEW_VERDICT_JSON_SCHEMA,
  ReviewVerdictSchema,
  RunEndingSchema,
  RunReportSchema,
  RunRequestSchema,
} from "../run-contract.ts";

const finding = {
  path: "src/model.ts",
  line: 12,
  problem: "It rounds too early.",
  evidence: "The test fails.",
};
const deletedComment = {
  path: "src/model.ts",
  problem: "The comment on why the price is rounded late was deleted.",
  evidence: "The diff removes it.",
};
const keptReason = { ...deletedComment, reasonKeptIn: "src/model.test.ts" };

describe("the known places in the request of a run", () => {
  const requestWith = (knownPlaces?: unknown) =>
    RunRequestSchema.safeParse({ ...runRequest({ path: "/workspaces/stream-1" }), knownPlaces });

  it("may be left out, as an older boros did", () => {
    const { data, success } = requestWith();
    expect(success).toBe(true);
    expect(data?.knownPlaces).toBeUndefined();
  });

  it.each([
    ["a name that is not whole", { places: { cache: "/caches" }, recordOfPlaces: {} }],
    ["a place that is not whole", { places: { "/caches": "caches" }, recordOfPlaces: {} }],
    ["a record of a name that is not whole", { places: {}, recordOfPlaces: { cache: "/data/a.json" } }],
    ["a record that is not whole", { places: {}, recordOfPlaces: { "/caches": "a.json" } }],
  ])("are refused with %s", (_what, knownPlaces) => {
    expect(requestWith(knownPlaces).success).toBe(false);
  });
});

describe("the verdict of a reviewer", () => {
  it.each([
    ["a problem", [finding]],
    ["a problem next to a deleted comment whose reason is kept", [keptReason, finding]],
    ["a deleted comment that names no place", [deletedComment]],
    ["a deleted comment whose place is blank", [{ ...deletedComment, reasonKeptIn: " " }]],
  ])("is refused when it approves and lists %s, at the findings, saying how to answer", (_what, findings) => {
    const read = ReviewVerdictSchema.safeParse({ verdict: "approve", findings });

    expect(read.success).toBe(false);
    expect(read.error?.issues).toEqual([
      expect.objectContaining({
        path: ["findings"],
        message:
          "An approval lists no findings but ones that fill reasonKeptIn: answer reject with the others, or approve without them",
      }),
    ]);
  });

  it.each([
    ["an approval with no findings", { verdict: "approve", findings: [] }],
    ["an approval that leaves the findings out", { verdict: "approve" }],
    [
      "an approval with a deleted comment whose reason is kept",
      { verdict: "approve", findings: [keptReason] },
    ],
    ["a rejection with findings", { verdict: "reject", findings: [finding] }],
    ["a rejection with none, which is read later", { verdict: "reject", findings: [] }],
  ])("reads %s", (_what, answer) => {
    expect(ReviewVerdictSchema.safeParse(answer).success).toBe(true);
  });

  it("tells the reviewer up front that an approval lists no problem", () => {
    expect(REVIEW_VERDICT_JSON_SCHEMA.properties.verdict.description).toBe(
      "approve when you found no problem that has evidence, with no finding but one that fills reasonKeptIn; reject otherwise",
    );
    expect(REVIEW_VERDICT_JSON_SCHEMA.properties.findings.description).toBe(
      "One entry for each problem. Empty when you approve, but for one that fills reasonKeptIn: an approval that lists any other is refused.",
    );
  });

  it("asks where the reason of a deleted comment is kept, in a field that a finding may leave out", () => {
    const { properties, required } = REVIEW_VERDICT_JSON_SCHEMA.properties.findings.items;

    expect(properties.reasonKeptIn).toEqual({
      type: "string",
      description:
        "Only for a comment that the change deleted: where its reason is kept now, as the path of the test, of the file with the `// why:` line or of the document. A finding that fills this is not held against the change. Leave it out when the reason is lost, and for every other problem",
    });
    expect(required).toEqual(["path", "problem", "evidence"]);
  });

  it("asks which step of the plan a rule forbids, as a whole number that a finding may leave out", () => {
    const { properties } = REVIEW_VERDICT_JSON_SCHEMA.properties.findings.items;

    expect(properties.stepAgainstRule).toEqual({
      type: "integer",
      description:
        "Only for a finding against the plan: the number, as the steps are listed, of the step that asks for what a rule of the repository forbids. Leave it out for every other problem",
    });
  });
});

describe("the answer of a run of a step", () => {
  it("no longer stops as blocked a complete step for a check it cannot run, as it stopped 9 of 22 first tries", () => {
    const { description } = RUN_VERDICT_JSON_SCHEMA.properties.status;

    expect(description).not.toContain("the checks pass;");
    expect(description).toContain(
      "done when the work of the step is complete and the checks you could run pass",
    );
    expect(description).toContain(
      "A check you cannot run here is run for you elsewhere: it does not make you blocked, out_of_reach or outside, you finish the work as done, and you name it in your summary.",
    );
    expect(description).toContain("blocked only when the work itself cannot be done");
  });

  it("may be that the only work left is outside what the run may change, and says when to answer so", () => {
    const { description } = RUN_VERDICT_JSON_SCHEMA.properties.status;
    const answer = { status: "out_of_reach", summary: "Only the merge is left." };

    expect(RunVerdictSchema.parse(answer)).toEqual(answer);
    expect(description).toContain(
      " out_of_reach when the only work left in the step is outside what you may change, such as the commit message, the branch or the merge, and your summary says which work that is. ",
    );
  });

  it("tells apart, whole, what cannot be done from a fault that no change in the folder can mend", () => {
    expect(RUN_VERDICT_JSON_SCHEMA.properties.status.description).toBe(
      "done when the work of the step is complete and the checks you could run pass. A check you cannot run here is run for you elsewhere: it does not make you blocked, out_of_reach or outside, you finish the work as done, and you name it in your summary. out_of_reach when the only work left in the step is outside what you may change, such as the commit message, the branch or the merge, and your summary says which work that is. blocked only when the work itself cannot be done. outside only when what stops the work is a fault that no change in this folder can mend, in boros, the machine or the setup: your summary says what it is and what shows it",
    );
  });

  it("is one of four and nothing else, both as it is asked and as it is read", () => {
    const summary = "Every program aborts when it starts.";
    const answers = ["done", "blocked", "out_of_reach", "outside"];
    const isRead = (status: string) => RunVerdictSchema.safeParse({ status, summary }).success;
    expect(RUN_VERDICT_JSON_SCHEMA.properties.status.enum).toEqual(answers);
    expect([...answers, "failed", ""].filter(isRead)).toEqual(answers);
  });

  it("asks a summary for every part of the report that the brief asks for, with no room of two sentences", () => {
    expect(RUN_VERDICT_JSON_SCHEMA.properties.summary.description).toBe(
      "What you did or what stops you; each check you could not run here; each thing the step asks that you did not do; the reading you took where the step left a choice; and what you saw outside the step and left alone",
    );
  });
});

describe("a run that its runtime put off", () => {
  it("keeps the model that is held, spelled as a route spells it", () => {
    const held = { kind: "postponed", why: "Out of quota.", model: "claude-opus-5-6" };
    expect(RunEndingSchema.parse(held)).toEqual(held);
    expect(RunEndingSchema.safeParse({ ...held, model: "" }).success).toBe(false);
  });

  it("holds the whole runtime when it names no model", () => {
    expect(RunEndingSchema.parse({ kind: "postponed", why: "Out of quota." })).not.toHaveProperty("model");
  });

  it("carries that the model is missing, which nothing but true says", () => {
    const missing = {
      kind: "postponed",
      why: "It does not exist.",
      model: "claude-opus-4-1",
      modelMissing: true,
    };
    expect(RunEndingSchema.parse(missing)).toStrictEqual(missing);
    expect(RunEndingSchema.safeParse({ ...missing, modelMissing: false }).success).toBe(false);
  });
});

describe("what a runtime says of a run that did not answer", () => {
  it.each(["failed", "postponed"])(
    "is taken as long as the limit when the run %s, and refused one longer",
    (kind) => {
      const isRead = (why: string) => RunEndingSchema.safeParse({ kind, why }).success;
      expect(isRead("w".repeat(MAX_ENDING_CHARS))).toBe(true);
      expect(isRead("w".repeat(MAX_ENDING_CHARS + 1))).toBe(false);
    },
  );
});

describe("a run that failed", () => {
  const failed = { kind: "failed", why: "The run passed its time limit of 60 minutes and was stopped." };

  it("may say that its time limit ended it, and no other cause", () => {
    const pastLimit = { ...failed, cause: "time_limit" };
    expect(RunEndingSchema.parse(pastLimit)).toEqual(pastLimit);
    for (const cause of ["stopped", "", null, true]) {
      expect(RunEndingSchema.safeParse({ ...failed, cause }).success, String(cause)).toBe(false);
    }
  });

  it("reads from a report written before it had a cause or a time of its commands, with neither", () => {
    const report = { ending: failed, usage: NO_USAGE };
    const read = RunReportSchema.parse(report);
    expect(read).toEqual(report);
    expect(read.ending).not.toHaveProperty("cause");
    expect(read.usage).not.toHaveProperty("commandsMs");
  });

  it("keeps in its report the cause and how much of its time went to commands", () => {
    const report = {
      ending: { ...failed, cause: "time_limit" },
      usage: { ...NO_USAGE, durationMs: 64_000, commandsMs: 41_000, notKnown: true },
    };
    expect(RunReportSchema.parse(report)).toEqual(report);
  });
});

describe("the brief of a run", () => {
  it.each(["opening", "followUp"])(
    "is taken with an %s as long as the limit, and refused one longer",
    (part) => {
      const briefWith = (length: number) => ({ opening: "Write it.", [part]: "x".repeat(length) });
      expect(BriefSchema.safeParse(briefWith(510_000)).success).toBe(true);
      expect(BriefSchema.safeParse(briefWith(510_001)).success).toBe(false);
    },
  );
});

describe("the access of a run, by what the run is for", () => {
  const asked = (fields: Record<string, unknown>) =>
    RunRequestSchema.safeParse({ ...runRequest({ path: "/w" }), ...fields });
  const refusedAtAccess = (message: string) => [expect.objectContaining({ path: ["access"], message })];
  const researchOnlyWithWeb = "Research reaches the web and nothing else: ask for it with the access `web`.";
  const webOnlyForResearch =
    "Only research may reach the web: ask for this run with the access `write` or `read`.";

  it("takes research that reaches the web", () => {
    expect(asked({ purpose: "research", access: "web" }).data).toMatchObject({
      purpose: "research",
      access: "web",
    });
  });

  it.each(["write", "read"])(
    "refuses research with the access %s, at the access, saying what to ask",
    (access) => {
      expect(asked({ purpose: "research", access }).error?.issues).toEqual(
        refusedAtAccess(researchOnlyWithWeb),
      );
    },
  );

  it.each(["plan", "implement", "review", "propose", "diagnose", "replan", "analyze"])(
    "refuses the web for a run that is to %s, at the access, saying what to ask",
    (purpose) => {
      expect(asked({ purpose, access: "web" }).error?.issues).toEqual(refusedAtAccess(webOnlyForResearch));
    },
  );

  it("refuses the web for an interview, which reads, saying both what it may ask", () => {
    expect(asked({ purpose: "interview", access: "web" }).error?.issues).toEqual([
      ...refusedAtAccess("An interview may not write: ask for it with the access `read`."),
      ...refusedAtAccess(webOnlyForResearch),
    ]);
  });

  it("refuses the web for a run whose purpose is left out", () => {
    const { purpose: _left, ...request } = runRequest({ path: "/w", access: "web" });
    expect(RunRequestSchema.safeParse(request).error?.issues).toEqual(refusedAtAccess(webOnlyForResearch));
  });
});

describe("the report of a run", () => {
  it("keeps the session that the run can be picked up from", () => {
    const report = {
      ending: { kind: "failed", why: "Out of turns." },
      usage: NO_USAGE,
      session: "session-a",
    };
    expect(RunReportSchema.parse(report)).toEqual(report);
  });
});
