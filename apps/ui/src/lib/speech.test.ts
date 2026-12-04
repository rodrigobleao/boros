import { describe, expect, it } from "vitest";
import {
  appendTranscript,
  getSpeechRecognition,
  type Recognition,
  type RecognitionResultEvent,
  startDictation,
} from "./speech";

class FakeRecognition implements Recognition {
  static last: FakeRecognition | undefined;
  lang = "";
  continuous = true;
  interimResults = true;
  onresult: Recognition["onresult"] = null;
  onerror: Recognition["onerror"] = null;
  onend: Recognition["onend"] = null;
  calls: string[] = [];
  constructor() {
    FakeRecognition.last = this;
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
