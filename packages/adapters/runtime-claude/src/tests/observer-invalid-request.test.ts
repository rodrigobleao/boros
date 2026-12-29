import { MAX_ENDING_CHARS, RunReportSchema } from "@boros/application";
import { MARK_OF_PRINTED_KEY, PRINTED_KEY } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import {
  assistant,
  endedInError,
  fromSubagent,
  init,
  invalidRequest,
  MODEL_REFUSAL,
  missingModel,
  QUOTA_REFUSAL,
  rateLimit,
  result,
  WORDS_OF_INVALID_REQUEST,
} from "../testing/messages.ts";
import { reportOf } from "../testing/observe.ts";

const MODEL = "claude-opus-4-1";

const INVALID = { kind: "invalid_request", why: WORDS_OF_INVALID_REQUEST };
const WITHOUT_DETAIL = {
  kind: "invalid_request",
  why: "Claude called the request invalid and gave no detail.",
};
const OUT_OF_QUOTA = { kind: "postponed", why: "Claude is out of quota." };

const endedWithoutDetail = result({
  subtype: "error_during_execution",
  is_error: true,
  result: "",
  structured_output: undefined,
});

const stoppedBy = (subtype: string) => result({ subtype, is_error: true, structured_output: undefined });

const failedWith = (words: string) => ({
  kind: "failed",
  why: `Claude Code stopped with an error: ${words}`,
});

const endingOn = (...messages: unknown[]) => reportOf([init, ...messages], undefined, MODEL).ending;

describe("a run whose session ended on a request that Claude calls invalid", () => {
  it("ends with the words of the message that had the error, and holds nothing", () => {
    expect(endingOn(invalidRequest(), endedInError("Other words."))).toStrictEqual(INVALID);
    expect(endingOn(invalidRequest(`  ${WORDS_OF_INVALID_REQUEST}\n`), endedInError())).toStrictEqual(
      INVALID,
    );
  });

  it("ends with every block of text of that message", () => {
    const message = invalidRequest();
    const content = [
      { type: "text", text: "API Error: 400" },
      { type: "image" },
      { type: "text", text: "Bad." },
    ];
    const said = { ...message, message: { ...message.message, content } };
    expect(endingOn(said, endedInError())).toStrictEqual({
      kind: "invalid_request",
      why: "API Error: 400  Bad.",
    });
  });

  it("ends with the text of the result when that message has none", () => {
    for (const empty of ["", " \n"]) {
      expect(endingOn(invalidRequest(empty), endedInError())).toStrictEqual(INVALID);
    }
    const listed = { ...endedWithoutDetail, errors: [WORDS_OF_INVALID_REQUEST] };
    expect(endingOn(invalidRequest(""), listed)).toStrictEqual(INVALID);
  });

  it("says that there was no detail when neither of them has a text", () => {
    expect(endingOn(invalidRequest(""), endedWithoutDetail)).toStrictEqual(WITHOUT_DETAIL);
    expect(endingOn(invalidRequest(""))).toStrictEqual(WITHOUT_DETAIL);
  });

  it("ends so too when the session broke before it gave a result", () => {
    expect(endingOn(invalidRequest())).toStrictEqual(INVALID);
  });

  it("tells no more than the contract of a run takes, and no line that holds a key", () => {
    const long = reportOf([init, invalidRequest("w".repeat(MAX_ENDING_CHARS + 1)), endedInError()]);
    expect(RunReportSchema.parse(long).ending).toStrictEqual({
      kind: "invalid_request",
      why: "w".repeat(MAX_ENDING_CHARS),
    });
    const withKey = `${WORDS_OF_INVALID_REQUEST}\n${PRINTED_KEY}`;
    expect(endingOn(invalidRequest(withKey), endedInError())).toStrictEqual({
      kind: "invalid_request",
      why: `${WORDS_OF_INVALID_REQUEST}\n${MARK_OF_PRINTED_KEY}`,
    });
  });
});

describe("a request that is too long for the model", () => {
  const WORDS_OF_TOO_LONG = [
    "Prompt is too long",
    "Prompt is too long · automatic compaction failed: API Error: 500 Internal server error",
    "API Error: 400 prompt is too long: 213462 tokens > 200000 maximum",
    'API Error: 413 {"type":"error","error":{"type":"request_too_large","message":"It exceeds the size."}}',
    "Request too large (max 32MB). Remove older images or compact the conversation.",
    "API Error: 400 messages: too many total text bytes: 9000001 > 9000000",
  ];

  it.each(["prompt_too_long", "blocking_limit", "rapid_refill_breaker"])(
    "fails the run as the work when the result says %s, whatever the words are",
    (reason) => {
      for (const words of [WORDS_OF_INVALID_REQUEST, "Prompt is too long"]) {
        expect(endingOn(invalidRequest(words), endedInError(words, reason))).toStrictEqual(failedWith(words));
      }
    },
  );

  it.each(WORDS_OF_TOO_LONG)("fails the run as the work when the result gives no reason: %s", (words) => {
    expect(endingOn(invalidRequest(words), endedInError(words))).toStrictEqual(failedWith(words));
    expect(endingOn(invalidRequest(""), endedInError(words))).toStrictEqual(failedWith(words));
    expect(endingOn(invalidRequest(words), endedInError(words, 7))).toStrictEqual(failedWith(words));
  });

  it("fails the run as the work when the session broke before it gave a result", () => {
    expect(endingOn(invalidRequest("Prompt is too long"))).toStrictEqual({
      kind: "failed",
      why: "Claude Code ended without a result.",
    });
  });

  it("is not read in the words of a request whose result gives another reason", () => {
    const words = "API Error: 400 tools.2: the name `prompt is too long` is not valid";
    for (const reason of ["api_error", "image_error", "a_reason_of_a_later_version"]) {
      expect(endingOn(invalidRequest(words), endedInError(words, reason))).toStrictEqual({
        kind: "invalid_request",
        why: words,
      });
    }
  });
});

describe("a refusal that is not of the request, beside the error of an invalid one", () => {
  const wrapped = (refusal: string) => `Prompt is too long · automatic compaction failed: ${refusal}`;

  it("stays a refusal for quota when a failed compaction wraps it", () => {
    const words = wrapped(QUOTA_REFUSAL);
    for (const ended of [endedInError(words), endedInError(words, "prompt_too_long"), endedWithoutDetail]) {
      expect(endingOn(invalidRequest(words), ended)).toStrictEqual(OUT_OF_QUOTA);
    }
    expect(endingOn(invalidRequest(words))).toStrictEqual(OUT_OF_QUOTA);
    expect(endingOn(invalidRequest(), endedInError(words))).toStrictEqual(OUT_OF_QUOTA);
  });

  it("still holds the model that the wrapped refusal names, and keeps the instant of a notice", () => {
    const words = wrapped(MODEL_REFUSAL);
    const notice = rateLimit("rejected", 1_800_000_000);
    expect(endingOn(notice, invalidRequest(words), endedInError(words))).toStrictEqual({
      ...OUT_OF_QUOTA,
      until: 1_800_000_000_000,
      model: MODEL,
    });
  });

  it.each([
    ["rate_limit", "Claude is out of quota."],
    ["overloaded", "The service of Claude is overloaded."],
    ["server_error", "The service of Claude answered with an error."],
    ["authentication_failed", "Claude Code is not signed in."],
    ["oauth_org_not_allowed", "The organization of this sign-in may not use Claude Code."],
    ["account_on_hold", "The account of Claude is on hold."],
    ["verification_required", "The account of Claude asks for verification."],
    ["billing_error", "The account of Claude has a billing problem."],
    ["cloud_credential_error", "The cloud credentials that Claude Code uses are not valid."],
  ])("stays what it was for the error %s, before it or after it", (error, why) => {
    const refused = assistant("API error", error, "<synthetic>");
    expect(endingOn(refused, invalidRequest(), endedInError())).toStrictEqual({ kind: "postponed", why });
    expect(endingOn(invalidRequest(), refused, endedInError())).toStrictEqual({ kind: "postponed", why });
  });

  it("stays a model that does not exist, before it or after it", () => {
    const missing = {
      kind: "postponed",
      why: `The model ${MODEL} does not exist, or the account of Claude may not use it.`,
      model: MODEL,
      modelMissing: true,
    };
    expect(endingOn(missingModel, invalidRequest(), endedInError())).toStrictEqual(missing);
    expect(endingOn(invalidRequest(), missingModel, endedInError())).toStrictEqual(missing);
  });
});

describe("a request called invalid that the session got past", () => {
  it("changes nothing of a session that ended well", () => {
    expect(endingOn(invalidRequest(), assistant("Done."), result()).kind).toBe("answered");
    expect(endingOn(invalidRequest(), result()).kind).toBe("answered");
  });

  it("is not why the session failed once the agent spoke again", () => {
    const words = "The process of a tool ended.";
    expect(endingOn(invalidRequest(), assistant("Working."), endedInError(words))).toStrictEqual(
      failedWith(words),
    );
    expect(endingOn(invalidRequest(), assistant("Working."))).toStrictEqual({
      kind: "failed",
      why: "Claude Code ended without a result.",
    });
  });

  it("is not why the session failed once another error came after it", () => {
    const words = "The answer passed the most tokens that it may have.";
    const cutShort = assistant(words, "max_output_tokens", "<synthetic>");
    expect(endingOn(invalidRequest(), cutShort, endedInError(words))).toStrictEqual(failedWith(words));
  });

  it.each([
    ["error_max_budget_usd", "The run reached its cost limit of $2.00 and was stopped."],
    ["error_max_turns", "The run reached its limit of turns and was stopped."],
    ["error_max_structured_output_retries", "The agent did not give its answer in the form that was asked."],
  ])("is not why a session failed that ended by %s", (subtype, why) => {
    const failed = { kind: "failed", why };
    expect(endingOn(invalidRequest(), assistant("Working."), stoppedBy(subtype))).toStrictEqual(failed);
    expect(endingOn(invalidRequest(), stoppedBy(subtype))).toStrictEqual(failed);
  });

  it("is still why the session ended when only a subagent, or Claude Code itself, spoke after it", () => {
    const later = [
      fromSubagent(assistant("Working.")),
      fromSubagent(invalidRequest("Other words.")),
      assistant("Stopped.", undefined, "<synthetic>"),
    ];
    for (const spoken of later) {
      expect(endingOn(invalidRequest(), spoken, endedInError())).toStrictEqual(INVALID);
    }
  });
});

describe("a request called invalid inside a subagent", () => {
  it("is not the error of the run, which fails for its own reason", () => {
    const words = "The process of a tool ended.";
    const met = [assistant("Working."), fromSubagent(invalidRequest())];
    expect(endingOn(...met, endedInError(words))).toStrictEqual(failedWith(words));
    expect(endingOn(...met, result()).kind).toBe("answered");
  });
});
