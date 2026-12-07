import { describe, expect, it } from "vitest";
import {
  type Arrival,
  distanceFromEnd,
  isAtEnd,
  jumped,
  jumpLabel,
  onScroll,
  onTimeline,
  type ScrollState,
  START,
} from "./chat-scroll";

const msg = (key: string, from: Arrival["from"] = "assistant"): Arrival => ({ key, from });
const open = (...items: Arrival[]): ScrollState =>
  onTimeline(START, { chat: "s", loaded: true, items, atEnd: true }).state;
const away = (state: ScrollState, ...items: Arrival[]) =>
  onTimeline(state, { chat: "s", loaded: true, items, atEnd: false });

describe("following the chat", () => {
  it("opens a chat at its end", () => {
    const r = onTimeline(START, { chat: "s", loaded: true, items: [msg("a")], atEnd: false });
    expect(r.scroll).toBe(true);
    expect(jumpLabel(r.state)).toBeNull();
  });

  it("opens at the end when the messages load after the screen", () => {
    const empty = onTimeline(START, { chat: "s", loaded: false, items: [], atEnd: true }).state;
    const r = onTimeline(empty, { chat: "s", loaded: true, items: [msg("a")], atEnd: false });
    expect(r.scroll).toBe(true);
    expect(jumpLabel(r.state)).toBeNull();
  });

  it("scrolls to a new message when the user is at the end, with no jump button", () => {
    const r = onTimeline(open(msg("a")), {
      chat: "s",
      loaded: true,
      items: [msg("a"), msg("b")],
      atEnd: true,
    });
    expect(r.scroll).toBe(true);
    expect(jumpLabel(r.state)).toBeNull();
  });

  it("does not move a user who scrolled up, and counts the new message", () => {
    const r = away(open(msg("a")), msg("a"), msg("b"));
    expect(r.scroll).toBe(false);
    expect(jumpLabel(r.state)).toBe("Jump to latest (1)");
  });

  it("keeps counting messages that arrive while away", () => {
    const first = away(open(msg("a")), msg("a"), msg("b")).state;
    const r = away(first, msg("a"), msg("b"), msg("c", "system"));
    expect(jumpLabel(r.state)).toBe("Jump to latest (2)");
  });

  it("does not count tool calls or the user's own stored message", () => {
    const r = away(open(msg("a")), msg("a"), msg("t", "tool"), msg("u", "user"));
    expect(r.scroll).toBe(false);
    expect(jumpLabel(r.state)).toBeNull();
  });

  it("scrolls to a message the user has just sent, wherever they were", () => {
    const r = away(open(msg("a")), msg("a"), msg("k", "local"));
    expect(r.scroll).toBe(true);
    expect(jumpLabel(r.state)).toBeNull();
  });

  it("starts over in another chat", () => {
    const counted = away(open(msg("a")), msg("a"), msg("b")).state;
    const r = onTimeline(counted, { chat: "other", loaded: true, items: [msg("z")], atEnd: false });
    expect(r.scroll).toBe(true);
    expect(jumpLabel(r.state)).toBeNull();
  });

  it("hides the jump button after jumping", () => {
    expect(jumpLabel(jumped(away(open(msg("a")), msg("a"), msg("b")).state))).toBeNull();
  });

  it("hides the jump button once the user scrolls to the end", () => {
    const counted = away(open(msg("a")), msg("a"), msg("b")).state;
    expect(jumpLabel(onScroll(counted, false))).toBe("Jump to latest (1)");
    expect(jumpLabel(onScroll(counted, true))).toBeNull();
  });
});

describe("being at the end", () => {
  const box = (scrollTop: number) => ({ scrollTop, scrollHeight: 2000, clientHeight: 500 });

  it("measures how far the view is above the end", () => {
    expect(distanceFromEnd(box(900))).toBe(600);
  });

  it("allows for a few pixels of rounding and padding", () => {
    expect(isAtEnd(box(1500))).toBe(true);
    expect(isAtEnd(box(1470))).toBe(true);
  });

  it("is not at the end when scrolled up", () => {
    expect(isAtEnd(box(900))).toBe(false);
  });
});
