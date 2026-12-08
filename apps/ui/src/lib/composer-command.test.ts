import { describe, expect, it } from "vitest";
import {
  ARMABLE,
  activeOption,
  type Composer,
  disarm,
  EMPTY,
  isArmable,
  keyDown,
  outgoing,
  pick,
  prefill,
  settle,
  toggle,
  type,
} from "./composer-command";

const armed = (command: Composer["armed"], text = ""): Composer => ({ ...EMPTY, armed: command, text });
const slash = type(EMPTY, "/");
const press = (state: Composer, key: string, mods: { shiftKey?: boolean; repeat?: boolean } = {}) =>
  keyDown(state, { key, shiftKey: false, repeat: false, isComposing: false, ...mods });

describe("arming a command", () => {
  it("offers bite, strike and milk only", () => {
    expect(ARMABLE).toEqual(["bite", "strike", "milk"]);
    expect(isArmable("strike")).toBe(true);
    expect(isArmable("eat")).toBe(false);
  });

  it("arms a command and keeps the text", () => {
    expect(toggle({ ...EMPTY, text: "auth" }, "strike")).toEqual(armed("strike", "auth"));
  });

  it("disarms when the armed command is tapped again", () => {
    expect(toggle(armed("strike"), "strike")).toEqual(EMPTY);
  });

  it("switches to another command", () => {
    expect(toggle(armed("strike"), "milk")).toEqual(armed("milk"));
  });

  it("disarms and keeps the text", () => {
    expect(disarm(armed("bite", "UI-13"))).toEqual({ ...EMPTY, text: "UI-13" });
  });

  it("removes the slash when a command is tapped while the menu is open", () => {
    expect(toggle(slash, "milk")).toEqual(armed("milk"));
  });
});

describe("backspace", () => {
  it("disarms in an empty composer", () => {
    expect(press(armed("bite"), "Backspace")).toEqual({ state: EMPTY, handled: true, send: false });
  });

  it("is left to the textarea when there is text", () => {
    expect(press(armed("bite", "U"), "Backspace").handled).toBe(false);
  });

  it("does not disarm while the key is held down from deleting text", () => {
    expect(press(armed("bite"), "Backspace", { repeat: true }).state).toEqual(armed("bite"));
  });
});

describe("what is sent", () => {
  it("is the trimmed text as a message when nothing is armed", () => {
    expect(outgoing({ ...EMPTY, text: " hello " })).toEqual({ kind: "message", text: "hello" });
  });

  it("is nothing for an empty composer", () => {
    expect(outgoing({ ...EMPTY, text: "  " })).toBeNull();
  });

  it("prefixes strike to the text", () => {
    expect(outgoing(armed("strike", "owner/repo auth flow"))).toEqual({
      kind: "message",
      text: "strike owner/repo auth flow",
    });
  });

  it("is the bare command for milk without text", () => {
    expect(outgoing(armed("milk"))).toEqual({ kind: "message", text: "milk" });
  });

  it("runs bite with the text as its argument", () => {
    expect(outgoing(armed("bite", " UI-13 "))).toEqual({ kind: "bite", arg: "UI-13" });
  });

  it("runs bite without an argument when the text is empty", () => {
    expect(outgoing(armed("bite", " "))).toStrictEqual({ kind: "bite" });
  });

  it("clears the chip and the text once sent", () => {
    const sent = armed("bite", "UI-13");
    expect(settle(sent, sent)).toEqual(EMPTY);
  });

  it("keeps text typed while the command was running", () => {
    expect(settle(armed("bite", "next"), armed("bite", "UI-13"))).toEqual({ ...EMPTY, text: "next" });
  });

  it("keeps another command armed while the first was running", () => {
    expect(settle(armed("milk"), armed("bite"))).toEqual(armed("milk"));
  });
});

describe("slash menu", () => {
  it("opens when / is the first character of an empty composer", () => {
    expect(activeOption(slash)).toBe("bite");
  });

  it("stays closed for a / typed later or left after deleting", () => {
    expect(activeOption(type({ ...EMPTY, text: "a" }, "a/"))).toBeNull();
    expect(activeOption(type({ ...EMPTY, text: "/x" }, "/"))).toBeNull();
  });

  it("closes when the user keeps typing", () => {
    expect(activeOption(type(slash, "/s"))).toBeNull();
  });

  it("moves the active option down and wraps", () => {
    const one = press(slash, "ArrowDown").state;
    expect(activeOption(one)).toBe("strike");
    expect(activeOption(press(press(one, "ArrowDown").state, "ArrowDown").state)).toBe("bite");
  });

  it("moves the active option up and wraps", () => {
    expect(activeOption(press(slash, "ArrowUp").state)).toBe("milk");
  });

  it("arms the active option on Enter and removes the slash", () => {
    const r = press(press(slash, "ArrowDown").state, "Enter");
    expect(r).toEqual({ state: armed("strike"), handled: true, send: false });
  });

  it("arms a picked option even when it is already armed", () => {
    expect(pick(type(armed("milk"), "/"), "milk")).toEqual(armed("milk"));
  });

  it("closes on Escape and leaves the slash", () => {
    const r = press(slash, "Escape");
    expect(r.handled).toBe(true);
    expect(r.state).toEqual({ ...EMPTY, text: "/" });
  });

  it("does not disarm on Backspace of the slash", () => {
    expect(press(type(armed("bite"), "/"), "Backspace").handled).toBe(false);
  });
});

describe("enter", () => {
  it("sends when the menu is closed", () => {
    expect(press(armed("strike"), "Enter")).toEqual({ state: armed("strike"), handled: true, send: true });
  });

  it("is a new line with shift", () => {
    expect(press(armed("strike"), "Enter", { shiftKey: true }).handled).toBe(false);
  });
});

describe("starter text", () => {
  it("fills an empty composer", () => {
    expect(prefill(EMPTY, "Create a new card: ")).toEqual({ ...EMPTY, text: "Create a new card: " });
  });

  it("never replaces what the user already wrote", () => {
    const written = armed("strike", "auth");
    expect(prefill(written, "Create a new card: ")).toBe(written);
  });
});
