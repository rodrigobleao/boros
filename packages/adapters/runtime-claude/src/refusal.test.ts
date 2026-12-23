import { describe, expect, it } from "vitest";
import { cannotTakeWork, isQuotaRefusal } from "./refusal.ts";
import { QUOTA_REFUSAL } from "./testing/messages.ts";

describe("the words of a refusal", () => {
  it("are recognized as a whole short sentence, and not inside a longer text", () => {
    expect(isQuotaRefusal(QUOTA_REFUSAL)).toBe(true);
    expect(isQuotaRefusal("You’ve hit your weekly limit · resets 9pm (America/Fortaleza)")).toBe(true);
    expect(isQuotaRefusal("You've hit your limit")).toBe(true);
    expect(isQuotaRefusal(`The log says: ${QUOTA_REFUSAL}`)).toBe(false);
    expect(isQuotaRefusal(`${QUOTA_REFUSAL} ${"and then the agent went on explaining. ".repeat(8)}`)).toBe(
      false,
    );
    expect(isQuotaRefusal("Prompt is too long")).toBe(false);
  });

  it("tell an error about the account or the service from an error about the work", () => {
    expect(cannotTakeWork("rate_limit")).toBe("Claude is out of quota.");
    expect(cannotTakeWork("invalid_request")).toBeUndefined();
    expect(cannotTakeWork("model_not_found")).toBeUndefined();
    expect(cannotTakeWork(undefined)).toBeUndefined();
  });
});
