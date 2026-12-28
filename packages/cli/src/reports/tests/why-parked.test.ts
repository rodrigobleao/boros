import { describe, expect, it } from "vitest";
import { showWhyParked } from "../why-parked.ts";

const REFUSED = "The gate tests failed.";

describe("why a stream is parked, as the command line shows it", () => {
  it("is its detail alone when no gate printed anything", () => {
    expect(showWhyParked("three runs\n failed")).toBe("three runs failed");
    expect(showWhyParked(REFUSED, "")).toBe(REFUSED);
  });

  it("says nothing of a print that shows nothing", () => {
    expect(showWhyParked(REFUSED, " \r\n\u001b[31m\n\u001b[39m\u200b")).toBe(REFUSED);
  });

  it("is its detail and then what the gate printed, on one line that commands no terminal", () => {
    const printed = "\n\u001b[31mFAIL\u001b[39m a.test.ts\r\n  expected 2\u202e\n";
    expect(showWhyParked(REFUSED, printed)).toBe(`${REFUSED} It reported: FAIL a.test.ts expected 2`);
  });

  it("says once what the gate printed when the detail of an older log holds it already", () => {
    expect(showWhyParked(`${REFUSED} It reported: \n1 failed`, "\n1 failed")).toBe(
      `${REFUSED} It reported: 1 failed`,
    );
  });
});
