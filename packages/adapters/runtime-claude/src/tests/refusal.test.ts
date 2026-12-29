import { describe, expect, it } from "vitest";
import {
  cannotTakeWork,
  isInvalidRequest,
  isQuotaRefusal,
  isRequestTooLong,
  modelNamedBy,
  modelRefused,
} from "../refusal.ts";
import { MODEL_REFUSAL, QUOTA_REFUSAL } from "../testing/messages.ts";

const WEEKLY_REFUSAL = "You’ve hit your weekly limit · resets 9pm (America/Fortaleza)";

describe("the words of a refusal", () => {
  it("are recognized as a whole short sentence, and not inside a longer text", () => {
    expect(isQuotaRefusal(QUOTA_REFUSAL)).toBe(true);
    expect(isQuotaRefusal(WEEKLY_REFUSAL)).toBe(true);
    expect(isQuotaRefusal("You've hit your limit")).toBe(true);
    expect(isQuotaRefusal(`The log says: ${QUOTA_REFUSAL}`)).toBe(false);
    expect(isQuotaRefusal(`${QUOTA_REFUSAL} ${"and then the agent went on explaining. ".repeat(8)}`)).toBe(
      false,
    );
    expect(isQuotaRefusal("Prompt is too long")).toBe(false);
    expect(isQuotaRefusal(MODEL_REFUSAL)).toBe(true);
    const longest = `You've hit your limit ${"·".repeat(200 - 22)}`;
    expect(longest).toHaveLength(200);
    expect(isQuotaRefusal(longest)).toBe(true);
    expect(isQuotaRefusal(`${longest}·`)).toBe(false);
    expect(isQuotaRefusal(`The log says: ${MODEL_REFUSAL}`)).toBe(false);
  });

  it("are not the sentences that say extra usage now serves the session", () => {
    expect(isQuotaRefusal("You're now using extra usage")).toBe(false);
    expect(isQuotaRefusal("Now using extra usage")).toBe(false);
    expect(isQuotaRefusal("You're now using extra usage · Your limit resets 4:50pm")).toBe(false);
  });

  it("name a model when the limit is of one model, and none when it is of a window of time", () => {
    expect(modelNamedBy(MODEL_REFUSAL)).toBe("Opus");
    expect(modelNamedBy(`Prompt is too long · automatic compaction failed: ${MODEL_REFUSAL}`)).toBe("Opus");
    expect(modelNamedBy("You've hit your Opus weekly limit")).toBe("Opus");
    expect(modelNamedBy(QUOTA_REFUSAL)).toBeUndefined();
    expect(modelNamedBy(WEEKLY_REFUSAL)).toBeUndefined();
    expect(modelNamedBy("You've hit your limit")).toBeUndefined();
    expect(modelNamedBy("You've hit your 7-day limit")).toBeUndefined();
    expect(modelNamedBy(`The log says: ${MODEL_REFUSAL}`)).toBeUndefined();
  });

  it("hold the model of the run, as the run spells it, only when they name that model", () => {
    expect(modelRefused(MODEL_REFUSAL, "opus")).toBe("opus");
    expect(modelRefused(MODEL_REFUSAL, "claude-opus-5-6")).toBe("claude-opus-5-6");
    expect(modelRefused("You've hit your Opus 5 limit", "claude-opus-5-6")).toBe("claude-opus-5-6");
    expect(modelRefused("You've hit your Opus 5 limit", "claude-opus-4-6")).toBeUndefined();
    // A number of the refusal is a whole part of the name, in its place, and not a digit found anywhere in it.
    expect(modelRefused("You've hit your Opus 5 limit", "claude-opus-4-5")).toBeUndefined();
    expect(modelRefused("You've hit your Opus 5 limit", "claude-opus-15")).toBeUndefined();
    expect(modelRefused("You've hit your Opus 4.5 limit", "claude-opus-4-5")).toBe("claude-opus-4-5");
    expect(modelRefused("You've hit your Opus 4.5 limit", "claude-opus-4-6")).toBeUndefined();
    expect(modelRefused("You've hit your Opus 5 limit", "opus")).toBeUndefined();
    expect(modelRefused("You've hit your Sonnet limit", "claude-sonnet-5-6")).toBe("claude-sonnet-5-6");
    // A word of the refusal is a whole part of the name too: "Op" is no part of `claude-opus-5-6`.
    expect(modelRefused("You've hit your Op limit", "claude-opus-5-6")).toBeUndefined();
    expect(modelRefused("You've hit your 5 Opus limit", "claude-opus-5-6")).toBeUndefined();
    expect(modelRefused(MODEL_REFUSAL, "claude-sonnet-5-6")).toBeUndefined();
    expect(modelRefused(MODEL_REFUSAL, undefined)).toBeUndefined();
    for (const plan of [QUOTA_REFUSAL, WEEKLY_REFUSAL, "You've hit your limit"]) {
      expect(modelRefused(plan, "claude-opus-5-6")).toBeUndefined();
    }
  });

  it("tell an error about the account or the service from an error about the work", () => {
    expect(cannotTakeWork("rate_limit")).toBe("Claude is out of quota.");
    expect(cannotTakeWork("max_output_tokens")).toBeUndefined();
    expect(cannotTakeWork("model_not_found")).toBe(
      "The model that Claude Code uses for a route that names none does not exist, or the account of Claude may not use it.",
    );
    expect(cannotTakeWork(undefined)).toBeUndefined();
  });

  it("tell a request that Claude calls invalid from every other error", () => {
    expect(isInvalidRequest("invalid_request")).toBe(true);
    for (const error of ["max_output_tokens", "model_not_found", "rate_limit", undefined]) {
      expect(isInvalidRequest(error)).toBe(false);
    }
  });

  it("say that a request is too long only where the session gave no reason for its end", () => {
    const tooLong = "Prompt is too long";
    const invalid = "messages.1: text content blocks must be non-empty";
    expect(isRequestTooLong(undefined, tooLong)).toBe(true);
    expect(isRequestTooLong(undefined, invalid)).toBe(false);
    expect(isRequestTooLong(undefined, "")).toBe(false);
    expect(isRequestTooLong("prompt_too_long", invalid)).toBe(true);
    expect(isRequestTooLong("api_error", tooLong)).toBe(false);
  });
});
