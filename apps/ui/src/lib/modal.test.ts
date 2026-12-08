import { describe, expect, it, vi } from "vitest";
import { returnFocus, trapTab } from "./modal";

describe("a modal's focus", () => {
  const items = ["close", "link", "retry"];

  it("wraps Tab from the last element to the first, and Shift+Tab back", () => {
    expect(trapTab(items, "retry", false)).toBe("close");
    expect(trapTab(items, "close", true)).toBe("retry");
  });

  it("leaves Tab alone inside the dialog", () => {
    expect(trapTab(items, "link", false)).toBeNull();
    expect(trapTab(items, "close", false)).toBeNull();
  });

  it("brings focus back in when it is outside the dialog's elements", () => {
    expect(trapTab(items, "body", false)).toBe("close");
  });

  it("returns focus to the item that opened it, or the next candidate when that one is gone", () => {
    const gone = { focus: vi.fn(), isConnected: false };
    const heading = { focus: vi.fn(), isConnected: true };
    returnFocus(null, gone, heading);
    expect(gone.focus).not.toHaveBeenCalled();
    expect(heading.focus).toHaveBeenCalledOnce();
  });
});
