/**
 * The microphone button's gestures, as in WhatsApp: hold to talk, slide up to lock, slide left to cancel; holding
 * Option+Space does the same as holding the button. Kept out of the component so it runs without a DOM.
 */

import { appendTranscript, type Dictation, type RecognitionConstructor, startDictation } from "./speech";

/** How far up, in CSS pixels, a held pointer must slide to lock. */
export const LOCK_DISTANCE = 70;
/** How far left a held pointer must slide to cancel. */
export const CANCEL_DISTANCE = 100;

export interface MicView {
  phase: "idle" | "held" | "locked";
  /** True until the recognition has ended, which is a moment after a stop: the field must not be edited. */
  recording: boolean;
  /** Progress of the slide towards each threshold, from 0 to 1. */
  lock: number;
  cancel: number;
}

export interface MicHost {
  /** The message field. */
  read(): string;
  write(text: string): void;
  notice(message: string): void;
  change(view: MicView): void;
}

export interface MicPointer {
  pointerId: number;
  clientX: number;
  clientY: number;
  button: number;
}

export interface MicKey {
  code: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  preventDefault(): void;
}

export const IDLE: MicView = { phase: "idle", recording: false, lock: 0, cancel: 0 };

interface Take {
  /** The field as it was before this recording: what a cancel goes back to. */
  before: string;
  dictation?: Dictation;
}

function progress(distance: number, threshold: number): number {
  return Math.min(1, Math.max(0, distance / threshold));
}

export function createMicController(Recognition: RecognitionConstructor, host: MicHost) {
  let view = IDLE;
  let take: Take | undefined;
  /** The pointer holding the button, and where it went down. */
  let hold: { id: number; x: number; y: number } | undefined;
  /** The pointer pressing the stop button of a locked recording. */
  let stopPress: number | undefined;
  let keyHeld = false;
  /** Space stays swallowed until released, even if Option is let go first. */
  let swallowSpace = false;

  function show(next: Partial<MicView>): void {
    view = { ...view, ...next };
    host.change(view);
  }

  function forget(): void {
    hold = undefined;
    stopPress = undefined;
    keyHeld = false;
  }

  function start(phase: "held" | "locked"): void {
    // A previous recording still closing keeps the text it has shown and makes room for the new one.
    take?.dictation?.cancel();
    const current: Take = { before: host.read() };
    take = current;
    show({ phase, recording: true, lock: 0, cancel: 0 });
    const dictation = startDictation(Recognition, {
      onText: (spoken) => host.write(appendTranscript(current.before, spoken)),
      onError: (message) => host.notice(message),
      onEnd: () => {
        if (take !== current) return;
        take = undefined;
        forget();
        show(IDLE);
      },
    });
    current.dictation = dictation;
  }

  function stop(): void {
    forget();
    show({ phase: "idle", lock: 0, cancel: 0 });
    take?.dictation?.stop();
  }

  function discard(): void {
    const current = take;
    take = undefined;
    forget();
    current?.dictation?.cancel();
    if (current) host.write(current.before);
    show(IDLE);
  }

  return {
    pointerDown(event: MicPointer): void {
      if (event.button !== 0 || hold || keyHeld) return;
      if (view.phase === "locked") {
        stopPress = event.pointerId;
        return;
      }
      hold = { id: event.pointerId, x: event.clientX, y: event.clientY };
      start("held");
    },

    pointerMove(event: MicPointer): void {
      if (view.phase !== "held" || hold?.id !== event.pointerId) return;
      const lock = progress(hold.y - event.clientY, LOCK_DISTANCE);
      const cancel = progress(hold.x - event.clientX, CANCEL_DISTANCE);
      if (lock === 1 && lock >= cancel) {
        hold = undefined;
        show({ phase: "locked", lock: 0, cancel: 0 });
      } else if (cancel === 1) discard();
      else show({ lock, cancel });
    },

    pointerUp(event: MicPointer): void {
      if (stopPress === event.pointerId) stop();
      else if (view.phase === "held" && hold?.id === event.pointerId) stop();
    },

    /** The browser took the pointer away (a permission prompt, a system gesture). */
    pointerCancel(event: MicPointer): void {
      if (stopPress === event.pointerId) stopPress = undefined;
      else if (view.phase === "held" && hold?.id === event.pointerId) stop();
    },

    /** Activation without a pointer (keyboard, screen reader): starts locked, or stops. */
    activate(): void {
      if (view.phase === "locked") stop();
      else if (view.phase === "idle") start("locked");
    },

    keyDown(event: MicKey): void {
      if (event.code !== "Space") return;
      if (event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        swallowSpace = true;
        if (event.repeat || view.phase !== "idle") return;
        start("held");
        // A start that failed at once has already ended.
        keyHeld = take !== undefined;
      } else if (swallowSpace) {
        if (event.repeat) event.preventDefault();
        else swallowSpace = false;
      }
    },

    keyUp(event: MicKey): void {
      const alt = event.code === "AltLeft" || event.code === "AltRight";
      const space = event.code === "Space" && swallowSpace;
      if (space) swallowSpace = false;
      if (space || (alt && keyHeld)) event.preventDefault();
      if ((space || alt) && keyHeld) stop();
    },

    /** The window lost focus: releases will not be reported. A locked recording goes on. */
    blur(): void {
      swallowSpace = false;
      stopPress = undefined;
      if (view.phase === "held") stop();
    },

    /** Drops the recording, keeping the text already in the field. */
    dispose(): void {
      if (!take) return;
      take.dictation?.cancel();
      take = undefined;
      forget();
      show(IDLE);
    },
  };
}

export type MicController = ReturnType<typeof createMicController>;
