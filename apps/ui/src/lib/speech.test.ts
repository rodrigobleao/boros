import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendTranscript,
  getSpeechRecognition,
  RESTART_DELAY_MS,
  type Recognition,
  type RecognitionResultEvent,
  SILENCE_MS,
  STOP_TIMEOUT_MS,
  startDictation,
} from "./speech";

class FakeRecognition implements Recognition {
  lang = "";
  continuous = true;
  interimResults = true;
  onaudiostart: Recognition["onaudiostart"] = null;
  onresult: Recognition["onresult"] = null;
  onerror: Recognition["onerror"] = null;
  onend: Recognition["onend"] = null;
  calls: string[] = [];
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

function results(resultIndex: number, ...items: [string, boolean][]): RecognitionResultEvent {
  return { resultIndex, results: items.map(([transcript, isFinal]) => ({ isFinal, 0: { transcript } })) };
}

let made: FakeRecognition[] = [];
let Fake = fakeBrowser();

/** A new class per test: the app keeps one instance per browser API. */
function fakeBrowser() {
  return class extends FakeRecognition {
    constructor() {
      super();
      made.push(this);
    }
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  made = [];
  Fake = fakeBrowser();
});
afterEach(() => {
  vi.useRealTimers();
});

function listen(Constructor: new () => Recognition = Fake) {
  const heard: string[] = [];
  const errors: string[] = [];
  let ends = 0;
  const dictation = startDictation(Constructor, {
    onText: (t) => heard.push(t),
    onError: (r) => errors.push(r),
    onEnd: () => ends++,
  });
  return { dictation, heard, errors, ends: () => ends };
}

function fake(): FakeRecognition {
  const last = made.at(-1);
  if (!last) throw new Error("no recognition was created");
  return last;
}

/** The browser reports a result, then (as it would on its own) possibly the end. */
function say(...items: [string, boolean][]) {
  fake().onresult?.(results(0, ...items));
}

describe("speech recognition support", () => {
  it("finds the standard API", () => {
    expect(getSpeechRecognition({ SpeechRecognition: Fake })).toBe(Fake);
  });

  it("finds the webkit prefixed API", () => {
    expect(getSpeechRecognition({ webkitSpeechRecognition: Fake })).toBe(Fake);
  });

  it("reports no support without either API", () => {
    expect(getSpeechRecognition({})).toBeUndefined();
    expect(getSpeechRecognition(undefined)).toBeUndefined();
  });
});

describe("dictation", () => {
  it("always recognises Brazilian Portuguese, with interim results", () => {
    listen();
    expect(fake().lang).toBe("pt-BR");
    expect(fake().interimResults).toBe(true);
    expect(fake().continuous).toBe(true);
    expect(fake().calls).toEqual(["start"]);
  });

  it("replaces an interim result with the final one", () => {
    const { heard } = listen();
    say(["olá mun", false]);
    say(["olá mundo", true]);
    say(["olá mundo", true], [" tudo", false]);
    expect(heard).toEqual(["olá mun", "olá mundo", "olá mundo tudo"]);
  });

  it("asks recognition to stop and ends when it does", () => {
    const { dictation, ends } = listen();
    dictation.stop();
    expect(fake().calls).toEqual(["start", "stop"]);
    expect(ends()).toBe(0);
    fake().onend?.();
    expect(ends()).toBe(1);
  });

  it("delivers what arrives between the stop and the end", () => {
    const { dictation, heard } = listen();
    say(["bom", false]);
    dictation.stop();
    say(["bom dia", true]);
    expect(heard.at(-1)).toBe("bom dia");
  });

  it("restarts when the browser ends on its own, keeping the text", () => {
    const { heard, ends } = listen();
    say(["primeira", true]);
    vi.advanceTimersByTime(3000);
    fake().onend?.();
    say(["segunda", false]);
    expect(fake().calls).toEqual(["start", "start"]);
    expect(heard.at(-1)).toBe("primeira segunda");
    expect(ends()).toBe(0);
  });

  it.each(["no-speech", "aborted"])("goes on after a %s error", (error) => {
    const { errors, ends } = listen();
    fake().onerror?.({ error });
    fake().onend?.();
    vi.advanceTimersByTime(RESTART_DELAY_MS);
    expect(fake().calls).toEqual(["start", "start"]);
    expect(errors).toEqual([]);
    expect(ends()).toBe(0);
  });

  it("waits before restarting a recognition that ended at once", () => {
    listen();
    fake().onend?.();
    expect(fake().calls).toEqual(["start"]);
    vi.advanceTimersByTime(RESTART_DELAY_MS);
    expect(fake().calls).toEqual(["start", "start"]);
  });

  it("gives up when it cannot restart", () => {
    let starts = 0;
    class Once extends Fake {
      override start() {
        if (starts++ > 0) throw new Error("refused");
      }
    }
    const { errors, ends } = listen(Once);
    fake().onend?.();
    vi.advanceTimersByTime(RESTART_DELAY_MS * 10);
    expect(errors).toContain("Voice input failed: refused.");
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
    class Broken extends Fake {
      override start() {
        throw new Error("already started");
      }
    }
    const { errors, ends } = listen(Broken);
    expect(errors).toEqual(["Voice input failed: already started."]);
    expect(ends()).toBe(1);
  });

  it("stays silent after being cancelled", () => {
    const { dictation, heard, errors, ends } = listen();
    dictation.cancel();
    fake().onresult?.(results(0, ["late", true]));
    fake().onend?.();
    vi.advanceTimersByTime(SILENCE_MS);
    expect(heard).toEqual([]);
    expect(errors).toEqual([]);
    expect(ends()).toBe(0);
    expect(fake().calls).toContain("abort");
  });
});

describe("hearing nothing", () => {
  it("says no audio arrives when the browser reports nothing at all", () => {
    const { errors, ends } = listen();
    vi.advanceTimersByTime(SILENCE_MS);
    expect(errors).toEqual([expect.stringMatching(/^Voice input: no audio/)]);
    expect(ends()).toBe(0);
  });

  it("says no speech is detected when there is audio but no result", () => {
    const { errors } = listen();
    fake().onaudiostart?.();
    vi.advanceTimersByTime(SILENCE_MS);
    expect(errors).toEqual([expect.stringMatching(/^Voice input: no speech/)]);
  });

  it("asks to hold the button after a stop that came at once", () => {
    const { dictation, errors } = listen();
    dictation.stop();
    fake().onend?.();
    expect(errors).toEqual([expect.stringMatching(/Hold the button/)]);
  });

  it("explains a longer dictation stopped before anything was heard", () => {
    const { dictation, errors } = listen();
    vi.advanceTimersByTime(3000);
    dictation.stop();
    fake().onend?.();
    expect(errors).toEqual([expect.stringMatching(/^Voice input: no audio/)]);
  });

  it("stays quiet during a pause after speech", () => {
    const { errors } = listen();
    say(["oi", true]);
    vi.advanceTimersByTime(SILENCE_MS * 2);
    expect(errors).toEqual([]);
  });
});

describe("repeat use", () => {
  it("ends a stopped dictation even when the browser never reports the end", () => {
    const { dictation, ends } = listen();
    dictation.stop();
    vi.advanceTimersByTime(STOP_TIMEOUT_MS);
    expect(ends()).toBe(1);
    expect(fake().calls).toContain("abort");
  });

  it("replaces a recognition that never reported its end", () => {
    const first = listen();
    say(["um", true]);
    first.dictation.stop();
    vi.advanceTimersByTime(STOP_TIMEOUT_MS);
    const second = listen();
    say(["dois", true]);
    expect(made).toHaveLength(2);
    expect(second.heard).toEqual(["dois"]);
  });

  it("reuses a recognition that ended properly", () => {
    const first = listen();
    say(["um", true]);
    first.dictation.stop();
    fake().onend?.();
    const second = listen();
    say(["dois", true]);
    expect(made).toHaveLength(1);
    expect(second.heard).toEqual(["dois"]);
  });

  it("works again after a cancel", () => {
    listen().dictation.cancel();
    const second = listen();
    say(["dois", true]);
    expect(made).toHaveLength(2);
    expect(second.heard).toEqual(["dois"]);
  });

  it("reuses a cancelled recognition once it reported its end", () => {
    listen().dictation.cancel();
    fake().onend?.();
    listen();
    expect(made).toHaveLength(1);
  });

  it("replaces a kept recognition that refuses to start", () => {
    const first = listen();
    say(["um", true]);
    first.dictation.stop();
    fake().onend?.();
    fake().start = () => {
      throw new Error("InvalidStateError");
    };
    const second = listen();
    expect(made).toHaveLength(2);
    expect(second.errors).toEqual([]);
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
