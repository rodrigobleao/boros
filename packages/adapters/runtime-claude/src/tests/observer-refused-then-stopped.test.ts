import { describe, expect, it } from "vitest";
import { RunObserver } from "../observer.ts";
import {
  assistant,
  fromSubagent,
  init,
  MODEL_REFUSAL,
  missingModel,
  QUOTA_REFUSAL,
  rateLimit,
  result,
  toolCall,
} from "../testing/messages.ts";
import { LIMITS, reportOf } from "../testing/observe.ts";

const MODEL = "claude-opus-4-1";

const RESETS_AT_SECONDS = 1_800_000_000;
const notice = rateLimit("rejected", RESETS_AT_SECONDS);
const OUT_OF_QUOTA = { kind: "postponed", why: "Claude is out of quota." };
const OUT_OF_QUOTA_UNTIL_RESET = { ...OUT_OF_QUOTA, until: 1_800_000_000_000 };

const interrupted = result({
  subtype: "error_during_execution",
  is_error: true,
  result: "",
  structured_output: undefined,
});

const spokenByClaudeCode = (words: string) => assistant(words, undefined, "<synthetic>");

function endingAfterStop(messages: unknown[], messagesAfterStop: unknown[]) {
  const observer = new RunObserver(undefined, 10_000, LIMITS, "write", MODEL);
  for (const message of [init, ...messages]) observer.see(message, 10_000);
  observer.stop(12_000);
  for (const message of messagesAfterStop) observer.see(message, 13_000);
  return observer.report(14_200).ending;
}

const WAYS_TO_END = [
  {
    end: "left no result",
    messagesAfterStop: [],
    failed: { kind: "failed", why: "Claude Code ended without a result." },
  },
  {
    end: "left the result of an interrupted session",
    messagesAfterStop: [interrupted],
    failed: { kind: "failed", why: "Claude Code stopped with an error: it gave no detail." },
  },
];

const REFUSALS: [string, unknown[], unknown][] = [
  ["a notice of a rejected limit", [notice], OUT_OF_QUOTA_UNTIL_RESET],
  ["the words of Claude Code in place of the agent", [spokenByClaudeCode(QUOTA_REFUSAL)], OUT_OF_QUOTA],
  [
    "an overloaded service",
    [assistant("API error", "overloaded")],
    { kind: "postponed", why: "The service of Claude is overloaded." },
  ],
  [
    "a model that does not exist",
    [missingModel],
    {
      kind: "postponed",
      why: `The model ${MODEL} does not exist, or the account of Claude may not use it.`,
      model: MODEL,
      modelMissing: true,
    },
  ],
];

describe.each(WAYS_TO_END)(
  "a session that was refused, was then told to stop and $end",
  ({ messagesAfterStop, failed }) => {
    const endingOn = (messages: unknown[]) => endingAfterStop(messages, messagesAfterStop);

    it.each(REFUSALS)("is put off for %s when the agent said nothing after it", (_, refusal, ending) => {
      expect(endingOn([assistant("Working."), ...refusal])).toStrictEqual(ending);
    });

    it.each(REFUSALS)("fails, and is not put off for %s, when the agent spoke after it", (_, refusal) => {
      expect(endingOn([...refusal, assistant("Working.")])).toStrictEqual(failed);
      expect(endingOn([...refusal, toolCall("toolu_02", "Bash", { command: "ls" })])).toStrictEqual(failed);
    });

    it("is put off when only a subagent, or Claude Code itself, spoke after the refusal", () => {
      const notTheAgent = [
        fromSubagent(assistant("Working.")),
        spokenByClaudeCode("Stopped."),
        assistant("API error", "unknown"),
      ];
      for (const spoken of notTheAgent) {
        expect(endingOn([notice, spoken])).toStrictEqual(OUT_OF_QUOTA_UNTIL_RESET);
      }
    });

    it.each(REFUSALS)("is put off for %s that came after the agent spoke again", (_, refusal, ending) => {
      const earlier = [rateLimit("rejected", 1_700_000_000), spokenByClaudeCode(MODEL_REFUSAL)];
      expect(endingOn([...earlier, assistant("Working."), ...refusal])).toStrictEqual(ending);
    });

    it("keeps the instant of a notice when a later message says why, with no word of the agent between", () => {
      expect(endingOn([notice, assistant("API error", "rate_limit")])).toStrictEqual(
        OUT_OF_QUOTA_UNTIL_RESET,
      );
    });

    it("says nothing of a missing model once another refusal came after it", () => {
      expect(endingOn([missingModel, assistant("API error", "rate_limit")])).toStrictEqual(OUT_OF_QUOTA);
    });

    it("fails when extra usage served the rejected limit, also when the agent said nothing after it", () => {
      const served = rateLimit("rejected", RESETS_AT_SECONDS, { isUsingOverage: true });
      expect(endingOn([served])).toStrictEqual(failed);
      expect(endingOn([served, assistant("Working.")])).toStrictEqual(failed);
    });
  },
);

describe("a session told to stop whose result says more than that it was interrupted", () => {
  it("is put off when the result has the words of a refusal, with no instant of one the agent got past", () => {
    const refusedAgain = result({ is_error: true, result: QUOTA_REFUSAL, structured_output: undefined });
    expect(endingAfterStop([notice, assistant("Working.")], [refusedAgain])).toStrictEqual(OUT_OF_QUOTA);
  });

  it("is answered when it ended well after a rejected limit", () => {
    const answered = {
      kind: "answered",
      answer: { status: "done", summary: "Added the model and its test." },
    };
    expect(endingAfterStop([notice], [result()])).toStrictEqual(answered);
    expect(endingAfterStop([notice, assistant("Working.")], [result()])).toStrictEqual(answered);
  });
});

describe("a session that was refused and not told to stop", () => {
  it("is put off for a limit that the agent spoke after, when it left no result or an error", () => {
    const messages = [init, notice, assistant("Working.")];
    expect(reportOf(messages).ending).toStrictEqual(OUT_OF_QUOTA_UNTIL_RESET);
    expect(reportOf([...messages, interrupted]).ending).toStrictEqual(OUT_OF_QUOTA_UNTIL_RESET);
  });

  it("keeps the instant of a notice for a refusal that came after the agent spoke again", () => {
    const messages = [init, notice, assistant("Working."), assistant("API error", "overloaded")];
    expect(reportOf([...messages, interrupted]).ending).toStrictEqual({
      kind: "postponed",
      why: "The service of Claude is overloaded.",
      until: 1_800_000_000_000,
    });
  });
});
