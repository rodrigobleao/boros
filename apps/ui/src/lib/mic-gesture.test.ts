import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CANCEL_DISTANCE,
  createMicController,
  IDLE,
  LOCK_DISTANCE,
  type MicPointer,
  type MicView,
} from "./mic-gesture";
import { RESTART_DELAY_MS, type Recognition, STOP_TIMEOUT_MS } from "./speech";

let made: FakeRecognition[] = [];

class FakeRecognition implements Recognition {
  lang = "";
  continuous = false;
  interimResults = false;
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

beforeEach(() => {
  vi.useFakeTimers();
  made = [];
});
afterEach(() => {
  vi.useRealTimers();
});

function setup(initial = "") {
  const Browser = class extends FakeRecognition {
    constructor() {
      super();
      made.push(this);
    }
  };
  const state = { text: initial, view: IDLE as MicView, notices: [] as string[] };
  const mic = createMicController(Browser, {
    read: () => state.text,
    write: (text) => {
      state.text = text;
    },
    notice: (message) => state.notices.push(message),
    change: (view) => {
      state.view = view;
    },
  });
  return { mic, state };
}

function fake(): FakeRecognition {
  const last = made.at(-1);
  if (!last) throw new Error("no recognition was created");
  return last;
}

function say(transcript: string, isFinal = true) {
  fake().onresult?.({ resultIndex: 0, results: [{ isFinal, 0: { transcript } }] });
}

function pointer(dx = 0, dy = 0, pointerId = 1): MicPointer {
  return { pointerId, button: 0, clientX: 300 + dx, clientY: 600 + dy };
}

function key(code: string, init: { altKey?: boolean; repeat?: boolean } = {}) {
  const event = {
    code,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    ...init,
    prevented: false,
    preventDefault() {
      event.prevented = true;
    },
  };
  return event;
}

describe("push-to-talk", () => {
  it("dictates while held and stops on release, leaving the text for review", () => {
    const { mic, state } = setup("antes");
    mic.pointerDown(pointer());
    expect(state.view.phase).toBe("held");
    expect(fake().lang).toBe("pt-BR");
    say("olá", false);
    expect(state.text).toBe("antes olá");
    mic.pointerUp(pointer());
    expect(fake().calls).toEqual(["start", "stop"]);
    say("olá mundo");
    fake().onend?.();
    expect(state.text).toBe("antes olá mundo");
    expect(state.view).toEqual(IDLE);
  });

  it("stays recording until the recognition ends", () => {
    const { mic, state } = setup();
    mic.pointerDown(pointer());
    mic.pointerUp(pointer());
    expect(state.view).toMatchObject({ phase: "idle", recording: true });
  });

  it("ignores a secondary mouse button", () => {
    const { mic } = setup();
    mic.pointerDown({ ...pointer(), button: 2 });
    expect(made).toHaveLength(0);
  });

  it("stops when the browser takes the pointer away", () => {
    const { mic, state } = setup();
    mic.pointerDown(pointer());
    mic.pointerCancel(pointer());
    expect(state.view.phase).toBe("idle");
    expect(fake().calls).toContain("stop");
  });

  it("restarts when the browser ends while the button is still held", () => {
    const { mic, state } = setup();
    mic.pointerDown(pointer());
    fake().onend?.();
    vi.advanceTimersByTime(RESTART_DELAY_MS);
    expect(fake().calls).toEqual(["start", "start"]);
    expect(state.view.phase).toBe("held");
  });

  it("returns to idle when recognition fails", () => {
    const { mic, state } = setup();
    mic.pointerDown(pointer());
    fake().onerror?.({ error: "not-allowed" });
    expect(state.view).toEqual(IDLE);
    expect(state.notices).toHaveLength(1);
  });
});

describe("lock", () => {
  function locked(initial = "") {
    const context = setup(initial);
    context.mic.pointerDown(pointer());
    context.mic.pointerMove(pointer(0, -LOCK_DISTANCE));
    context.mic.pointerUp(pointer(0, -LOCK_DISTANCE));
    return context;
  }

  it("keeps dictating after release once slid up", () => {
    const { state } = locked();
    expect(state.view.phase).toBe("locked");
    expect(fake().calls).toEqual(["start"]);
  });

  it("shows progress before the threshold", () => {
    const { mic, state } = setup();
    mic.pointerDown(pointer());
    mic.pointerMove(pointer(0, -LOCK_DISTANCE / 2));
    expect(state.view).toMatchObject({ phase: "held", lock: 0.5 });
  });

  it("restarts through pauses and the browser ending on its own", () => {
    const { state } = locked();
    say("primeira");
    for (const error of ["no-speech", "aborted"]) {
      fake().onerror?.({ error });
      fake().onend?.();
      vi.advanceTimersByTime(RESTART_DELAY_MS);
    }
    vi.advanceTimersByTime(60_000);
    say("segunda");
    expect(fake().calls).toEqual(["start", "start", "start"]);
    expect(state.view.phase).toBe("locked");
    expect(state.text).toBe("primeira segunda");
  });

  it("goes on when the window loses focus", () => {
    const { mic, state } = locked();
    mic.blur();
    expect(state.view.phase).toBe("locked");
  });

  it("ends with the stop button", () => {
    const { mic, state } = locked();
    say("pronto");
    mic.pointerDown(pointer(0, 0, 2));
    mic.pointerUp(pointer(0, 0, 2));
    fake().onend?.();
    expect(state.view).toEqual(IDLE);
    expect(state.text).toBe("pronto");
  });

  it("starts locked and stops when activated without a pointer", () => {
    const { mic, state } = setup();
    mic.activate();
    expect(state.view.phase).toBe("locked");
    mic.activate();
    expect(fake().calls).toEqual(["start", "stop"]);
  });
});

describe("cancel", () => {
  it("removes only the text of the cancelled recording", () => {
    const { mic, state } = setup("digitado");
    mic.pointerDown(pointer());
    say("primeiro");
    mic.pointerUp(pointer());
    fake().onend?.();
    mic.pointerDown(pointer());
    say("errado", false);
    mic.pointerMove(pointer(-CANCEL_DISTANCE, 0));
    expect(state.text).toBe("digitado primeiro");
    expect(state.view).toEqual(IDLE);
    expect(fake().calls).toContain("abort");
  });
});

describe("starting again", () => {
  function expectToWork({ mic, state }: ReturnType<typeof setup>) {
    mic.pointerDown(pointer());
    say("de novo");
    expect(state.view.phase).toBe("held");
    expect(state.text).toMatch(/de novo$/);
  }

  it("works after a release", () => {
    const context = setup();
    context.mic.pointerDown(pointer());
    say("um");
    context.mic.pointerUp(pointer());
    fake().onend?.();
    expectToWork(context);
  });

  it("works when the browser never reported the end of the stopped one", () => {
    const context = setup();
    context.mic.pointerDown(pointer());
    context.mic.pointerUp(pointer());
    vi.advanceTimersByTime(STOP_TIMEOUT_MS);
    expectToWork(context);
  });

  it("works at once, before the stopped one has ended", () => {
    const context = setup();
    context.mic.pointerDown(pointer());
    say("um");
    context.mic.pointerUp(pointer());
    expectToWork(context);
    expect(context.state.text).toBe("um de novo");
    expect(made).toHaveLength(2);
  });

  it("works after the stop button", () => {
    const context = setup();
    context.mic.activate();
    context.mic.pointerDown(pointer());
    context.mic.pointerUp(pointer());
    fake().onend?.();
    expectToWork(context);
  });

  it("works after a cancel", () => {
    const context = setup();
    context.mic.pointerDown(pointer());
    context.mic.pointerMove(pointer(-CANCEL_DISTANCE, 0));
    expectToWork(context);
  });
});

describe("Option+Space", () => {
  it("dictates while held and inserts no character", () => {
    const { mic, state } = setup();
    const down = key("Space", { altKey: true });
    const repeat = key("Space", { altKey: true, repeat: true });
    mic.keyDown(down);
    mic.keyDown(repeat);
    expect(state.view.phase).toBe("held");
    mic.keyUp(key("Space", { altKey: true }));
    expect([down.prevented, repeat.prevented]).toEqual([true, true]);
    expect(fake().calls).toEqual(["start", "stop"]);
  });

  it("stops when Option is released first and keeps swallowing the held Space", () => {
    const { mic, state } = setup();
    mic.keyDown(key("Space", { altKey: true }));
    mic.keyUp(key("AltLeft"));
    const repeat = key("Space", { repeat: true });
    mic.keyDown(repeat);
    expect(state.view.phase).toBe("idle");
    expect(repeat.prevented).toBe(true);
  });

  it("leaves a plain Space alone", () => {
    const { mic } = setup();
    const space = key("Space");
    mic.keyDown(space);
    expect(space.prevented).toBe(false);
    expect(made).toHaveLength(0);
  });

  it("stops when the window loses focus", () => {
    const { mic, state } = setup();
    mic.keyDown(key("Space", { altKey: true }));
    mic.blur();
    expect(state.view.phase).toBe("idle");
  });
});

describe("dispose", () => {
  it("drops the recording and keeps the text", () => {
    const { mic, state } = setup();
    mic.pointerDown(pointer());
    say("fica", false);
    mic.dispose();
    expect(state.text).toBe("fica");
    expect(state.view).toEqual(IDLE);
  });
});
