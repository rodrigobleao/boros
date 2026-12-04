import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendTranscript,
  dictationField,
  getSpeechRecognition,
  type Recognition,
  type RecognitionResultEvent,
  startDictation,
} from "./speech";

class FakeRecognition implements Recognition {
  static last: FakeRecognition | undefined;
  static created = 0;
  lang = "";
  continuous = true;
  interimResults = true;
  onresult: Recognition["onresult"] = null;
  onerror: Recognition["onerror"] = null;
  onend: Recognition["onend"] = null;
  calls: string[] = [];
  constructor() {
    FakeRecognition.last = this;
    FakeRecognition.created++;
  }
  start() {
    this.calls.push("start");
  }
  stop() {
    this.calls.push("stop");
  }
  abort() {
    this.calls.push("abort");
  }
}

function listen(Constructor: new () => Recognition = FakeRecognition) {
  const heard: string[] = [];
  const errors: string[] = [];
  let ends = 0;
  const dictation = startDictation(Constructor, {
    language: "pt-PT",
    onText: (t) => heard.push(t),
    onInterim: () => {},
    onError: (r) => errors.push(r),
    onEnd: () => ends++,
  });
  return { dictation, heard, errors, ends: () => ends };
}

function fake(): FakeRecognition {
  if (!FakeRecognition.last) throw new Error("no recognition was created");
  return FakeRecognition.last;
}

function results(resultIndex: number, ...items: [string, boolean][]): RecognitionResultEvent {
  return { resultIndex, results: items.map(([transcript, isFinal]) => ({ isFinal, 0: { transcript } })) };
}

describe("speech recognition support", () => {
  it("finds the standard API", () => {
    expect(getSpeechRecognition({ SpeechRecognition: FakeRecognition })).toBe(FakeRecognition);
  });

  it("finds the webkit prefixed API", () => {
    expect(getSpeechRecognition({ webkitSpeechRecognition: FakeRecognition })).toBe(FakeRecognition);
  });

  it("reports no support without either API", () => {
    expect(getSpeechRecognition({})).toBeUndefined();
    expect(getSpeechRecognition(undefined)).toBeUndefined();
  });
});

describe("dictation", () => {
  it("starts recognition in the given language", () => {
    listen();
    expect(fake().lang).toBe("pt-PT");
    expect(fake().calls).toEqual(["start"]);
  });

  it("delivers only the new final results", () => {
    const { heard } = listen();
    fake().onresult?.(results(1, ["old", true], [" hello", true], ["wor", false]));
    expect(heard).toEqual([" hello"]);
  });

  it("asks recognition to stop and ends when it does", () => {
    const { dictation, ends } = listen();
    dictation.stop();
    expect(fake().calls).toEqual(["start", "stop"]);
    expect(ends()).toBe(0);
    fake().onend?.();
    expect(ends()).toBe(1);
  });

  it("explains a denied microphone permission and ends once", () => {
    const { errors, ends } = listen();
    const recognition = fake();
    const end = recognition.onend;
    recognition.onerror?.({ error: "not-allowed" });
    end?.();
    expect(errors).toEqual(["Voice input failed: microphone permission was denied."]);
    expect(ends()).toBe(1);
    expect(recognition.calls).toContain("abort");
  });

  it("names an unknown error code", () => {
    const { errors } = listen();
    fake().onerror?.({ error: "something-new" });
    expect(errors).toEqual(["Voice input failed: something-new."]);
  });

  it("reports a failure to start", () => {
    class Broken extends FakeRecognition {
      override start() {
        throw new Error("already started");
      }
    }
    const { errors, ends } = listen(Broken);
    expect(errors).toEqual(["Voice input failed: already started."]);
    expect(ends()).toBe(1);
  });

  it("stays silent after being cancelled", () => {
    const { dictation, heard, ends } = listen();
    dictation.cancel();
    fake().onresult?.(results(0, ["late", true]));
    fake().onend?.();
    expect(heard).toEqual([]);
    expect(ends()).toBe(0);
    expect(fake().calls).toContain("abort");
  });
});

const SILENCE =
  "Voice input: no speech heard yet. Still listening; check which microphone the browser uses, or tap the microphone to stop.";

/** Dictation wired to a message field, as the chat does it. */
function dictate(typed = "") {
  let value = typed;
  const notices: string[] = [];
  let ends = 0;
  const dictation = startDictation(FakeRecognition, {
    language: "pt-PT",
    ...dictationField({
      read: () => value,
      write: (next) => {
        value = next;
      },
    }),
    onError: (r) => notices.push(r),
    onEnd: () => ends++,
  });
  return {
    dictation,
    notices,
    ends: () => ends,
    field: () => value,
    type: (next: string) => {
      value = next;
    },
  };
}

function say(resultIndex: number, ...items: [string, boolean][]) {
  fake().onresult?.(results(resultIndex, ...items));
}

describe("live dictation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeRecognition.created = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The browser ends recognition on its own, some seconds after it started. */
  function browserEnds() {
    vi.advanceTimersByTime(3000);
    fake().onend?.();
    vi.advanceTimersByTime(500);
  }

  it("asks for continuous recognition with interim results", () => {
    dictate();
    expect(fake().continuous).toBe(true);
    expect(fake().interimResults).toBe(true);
  });

  it("shows interim text after the typed text and replaces it with the final text", () => {
    const { field } = dictate("fix the");
    say(0, ["log", false]);
    expect(field()).toBe("fix the log");
    say(0, ["login pa", false]);
    expect(field()).toBe("fix the login pa");
    say(0, ["login page", true]);
    expect(field()).toBe("fix the login page");
  });

  it("shows every pending fragment of an event", () => {
    const { field } = dictate();
    say(0, ["hello", false], [" world", false]);
    expect(field()).toBe("hello world");
    say(0, ["hello", true], [" world", false]);
    expect(field()).toBe("hello world");
  });

  it("writes a repeated final result only once", () => {
    const { field } = dictate();
    say(0, ["hello", true]);
    say(0, ["hello", true]);
    expect(field()).toBe("hello");
  });

  it("keeps listening when the browser ends recognition on its own", () => {
    const { field, ends } = dictate();
    say(0, ["first", true]);
    browserEnds();
    expect(FakeRecognition.created).toBe(2);
    expect(fake().calls).toEqual(["start"]);
    say(0, ["second", true]);
    expect(field()).toBe("first second");
    expect(ends()).toBe(0);
  });

  it("keeps interim text that the browser ended without finalising", () => {
    const { field } = dictate();
    say(0, ["first words", false]);
    browserEnds();
    say(0, ["more", false]);
    expect(field()).toBe("first words more");
  });

  it("keeps listening after a browser-initiated abort", () => {
    const { ends, notices } = dictate();
    vi.advanceTimersByTime(3000);
    fake().onerror?.({ error: "aborted" });
    browserEnds();
    expect(FakeRecognition.created).toBe(2);
    expect(notices).toEqual([]);
    expect(ends()).toBe(0);
  });

  it("keeps the final text when stopped", () => {
    const { dictation, field, ends } = dictate("note:");
    say(0, ["buy mil", false]);
    dictation.stop();
    say(0, ["buy milk", true]);
    fake().onend?.();
    vi.advanceTimersByTime(60_000);
    expect(field()).toBe("note: buy milk");
    expect(ends()).toBe(1);
    expect(FakeRecognition.created).toBe(1);
  });

  it("keeps the interim text when stopped before it became final", () => {
    const { dictation, field } = dictate();
    say(0, ["buy milk", false]);
    dictation.stop();
    fake().onend?.();
    expect(field()).toBe("buy milk");
  });

  it("ends even if the browser never confirms the stop", () => {
    const { dictation, field, ends } = dictate();
    say(0, ["buy milk", false]);
    dictation.stop();
    vi.advanceTimersByTime(5000);
    expect(ends()).toBe(1);
    expect(field()).toBe("buy milk");
    expect(fake().calls).toContain("abort");
  });

  it("ends at once when stopped between two recognitions", () => {
    const { dictation, ends } = dictate();
    vi.advanceTimersByTime(3000);
    fake().onend?.();
    dictation.stop();
    vi.advanceTimersByTime(60_000);
    expect(ends()).toBe(1);
    expect(FakeRecognition.created).toBe(1);
  });

  it("shows the no-speech notice once and keeps listening", () => {
    const { notices, ends } = dictate();
    fake().onerror?.({ error: "no-speech" });
    browserEnds();
    fake().onerror?.({ error: "no-speech" });
    browserEnds();
    expect(notices).toEqual([SILENCE]);
    expect(FakeRecognition.created).toBe(3);
    expect(ends()).toBe(0);
  });

  it("shows a notice when no result ever arrives", () => {
    const { notices, ends } = dictate();
    vi.advanceTimersByTime(10_000);
    expect(notices).toEqual([SILENCE]);
    expect(ends()).toBe(0);
  });

  it("shows no silence notice while results arrive", () => {
    const { notices } = dictate();
    vi.advanceTimersByTime(8000);
    say(0, ["hello", false]);
    vi.advanceTimersByTime(8000);
    expect(notices).toEqual([]);
  });

  it("gives up when the browser keeps ending recognition immediately", () => {
    const { notices, ends } = dictate();
    for (let i = 0; i < 10; i++) {
      fake().onend?.();
      vi.advanceTimersByTime(500);
    }
    expect(notices).toEqual(["Voice input failed: the browser keeps ending speech recognition."]);
    expect(ends()).toBe(1);
    expect(FakeRecognition.created).toBe(5);
  });

  it("turns off with a notice when a restart fails", () => {
    const { notices, ends } = dictate();
    vi.advanceTimersByTime(3000);
    const start = vi.spyOn(FakeRecognition.prototype, "start").mockImplementation(() => {
      throw new Error("not allowed to restart");
    });
    fake().onend?.();
    vi.advanceTimersByTime(500);
    start.mockRestore();
    expect(notices).toEqual(["Voice input failed: not allowed to restart."]);
    expect(ends()).toBe(1);
  });

  it("runs no timer after being cancelled", () => {
    const { dictation, notices } = dictate();
    dictation.cancel();
    vi.advanceTimersByTime(60_000);
    expect(notices).toEqual([]);
    expect(FakeRecognition.created).toBe(1);
  });

  it("does not bring back interim text the user removed, as when sending", () => {
    const { field, type } = dictate();
    say(0, ["send this", false]);
    type("");
    say(0, ["send this", true]);
    expect(field()).toBe("");
    say(1, ["send this", true], ["next", true]);
    expect(field()).toBe("next");
  });

  it("does not duplicate interim text the user typed after", () => {
    const { field, type } = dictate();
    say(0, ["hello", false]);
    type("hello!");
    say(0, ["hello", true]);
    expect(field()).toBe("hello!");
  });

  it("follows an edit made before the interim text", () => {
    const { field, type } = dictate("a");
    say(0, ["hel", false]);
    type("b hel");
    say(0, ["hello", true]);
    expect(field()).toBe("b hello");
  });
});

describe("appending a transcript", () => {
  it("separates it from existing text with a space", () => {
    expect(appendTranscript("fix the", " login ")).toBe("fix the login");
  });

  it("fills an empty field without a leading space", () => {
    expect(appendTranscript("", " hello")).toBe("hello");
  });

  it("adds no second space after trailing whitespace", () => {
    expect(appendTranscript("line one\n", "two")).toBe("line one\ntwo");
  });

  it("keeps the text when nothing was recognised", () => {
    expect(appendTranscript("draft", "  ")).toBe("draft");
  });
});
