import { RunReportSchema } from "@boros/application";
import { describe, expect, it } from "vitest";
import {
  assistant,
  endedOnMissingModel,
  fromSubagent,
  init,
  missingModel,
  QUOTA_REFUSAL,
  rateLimit,
  result,
} from "./testing/messages.ts";
import { reportOf } from "./testing/observe.ts";

const MODEL = "claude-opus-4-1";

const MISSING = {
  kind: "postponed",
  why: `The model ${MODEL} does not exist, or the account of Claude may not use it.`,
  model: MODEL,
  modelMissing: true,
};

const failedOnItsMerit = result({
  subtype: "error_max_budget_usd",
  is_error: true,
  structured_output: undefined,
});
const REACHED_ITS_COST = {
  kind: "failed",
  why: "The run reached its cost limit of $2.00 and was stopped.",
};

const endingOn = (messages: unknown[], model: string | undefined = MODEL) =>
  reportOf([init, ...messages], undefined, model).ending;

describe("a run whose session ended on a model that does not exist", () => {
  it("is put off, holds the model of its route alone, and says that the model is missing", () => {
    const { ending } = reportOf([init, missingModel, endedOnMissingModel], undefined, MODEL);
    expect(ending).toStrictEqual(MISSING);
  });

  it("is put off so too when the session broke before it gave a result", () => {
    expect(endingOn([missingModel])).toStrictEqual(MISSING);
  });

  it("holds the whole runtime when its route names no model", () => {
    const { ending } = reportOf([init, missingModel, endedOnMissingModel]);
    expect(ending).toStrictEqual({
      kind: "postponed",
      why: "The model that Claude Code uses for a route that names none does not exist, or the account of Claude may not use it.",
      modelMissing: true,
    });
  });

  it("says so in a report that the contract of a run keeps whole", () => {
    const report = reportOf([init, missingModel, endedOnMissingModel], undefined, MODEL);
    expect(RunReportSchema.parse(report).ending).toStrictEqual(MISSING);
  });

  it("takes no instant from a notice of the quota that came before: that one is not of the model", () => {
    const notice = rateLimit("rejected", 1_800_000_000);
    expect(endingOn([notice, missingModel, endedOnMissingModel])).toStrictEqual(MISSING);
  });
});

describe("a model that does not exist, met inside a subagent", () => {
  it("does not hold the model of the route: a session that then ended in error failed as before", () => {
    expect(endingOn([assistant("Working."), fromSubagent(missingModel), failedOnItsMerit])).toStrictEqual(
      REACHED_ITS_COST,
    );
  });

  it("takes nothing from a refusal of the session itself", () => {
    const refused = [assistant("API error", "overloaded"), fromSubagent(missingModel), failedOnItsMerit];
    expect(endingOn(refused)).toStrictEqual({
      kind: "postponed",
      why: "The service of Claude is overloaded.",
    });
  });
});

describe("a model that does not exist, which the session got past", () => {
  it("changes nothing of a session that ended well", () => {
    expect(endingOn([missingModel, assistant("Done."), result()]).kind).toBe("answered");
    expect(endingOn([missingModel, result()]).kind).toBe("answered");
  });

  it("is not why the session failed once the agent spoke again", () => {
    expect(endingOn([missingModel, assistant("Working."), failedOnItsMerit])).toStrictEqual(REACHED_ITS_COST);
  });

  it("is still why the session ended when only a subagent, or Claude Code itself, spoke after it", () => {
    const later = [fromSubagent(assistant("Working.")), assistant("Stopped.", undefined, "<synthetic>")];
    for (const spoken of later) {
      expect(endingOn([missingModel, spoken, endedOnMissingModel])).toStrictEqual(MISSING);
    }
  });

  it("is not told with a refusal that came after it, which holds what it says", () => {
    const outOfQuota = { kind: "postponed", why: "Claude is out of quota." };
    const later = [
      assistant("API error", "rate_limit"),
      assistant(QUOTA_REFUSAL, undefined, "<synthetic>"),
      rateLimit("rejected"),
    ];
    for (const refusal of later) {
      expect(endingOn([missingModel, refusal, failedOnItsMerit])).toStrictEqual(outOfQuota);
    }
  });

  it("leaves a refusal for quota that the agent spoke after as it was", () => {
    const refused = [rateLimit("rejected", 1_800_000_000), assistant("Working."), failedOnItsMerit];
    expect(endingOn(refused)).toStrictEqual({
      kind: "postponed",
      why: "Claude is out of quota.",
      until: 1_800_000_000_000,
    });
  });
});

describe("a request that Claude calls invalid", () => {
  it("fails the run, as an error of the work", () => {
    const words = "API Error: 400 messages.1.content is empty.";
    const invalid = assistant(words, "invalid_request", "<synthetic>");
    const ended = result({ is_error: true, result: words, structured_output: undefined });
    expect(endingOn([invalid, ended])).toStrictEqual({
      kind: "failed",
      why: `Claude Code stopped with an error: ${words}`,
    });
  });
});
