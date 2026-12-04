/** Voice input over the browser's speech recognition, which TypeScript's DOM library does not declare. */

export interface RecognitionResultEvent {
  readonly resultIndex: number;
  readonly results: ArrayLike<{
    readonly isFinal: boolean;
    readonly 0?: { readonly transcript: string };
  }>;
}

export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onaudiostart: (() => void) | null;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: { readonly error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type RecognitionConstructor = new () => Recognition;

export interface DictationOptions {
  /** Everything said since the dictation started, interim words included; each call replaces the previous one. */
  onText: (spoken: string) => void;
  /** A notice for the user: a failure, or nothing being heard. The dictation may still be running. */
  onError: (notice: string) => void;
  onEnd: () => void;
}

export interface Dictation {
  /** Stops listening; what was already said may still arrive before `onEnd`. */
  stop(): void;
  /** Drops the recognition: no callback runs afterwards. */
  cancel(): void;
}

export const LANGUAGE = "pt-BR";
/** How long a dictation may hear nothing before the user is told. */
export const SILENCE_MS = 8000;
/** How long the browser has to report the end after a stop, before the recognition is dropped. */
export const STOP_TIMEOUT_MS = 2000;
/** Pause before restarting a recognition that ended almost at once, so a refusing browser cannot spin. */
export const RESTART_DELAY_MS = 300;
const SHORT_SEGMENT_MS = 1000;
const MAX_START_FAILURES = 5;

const NO_AUDIO =
  "Voice input: no audio is reaching the browser. Check which microphone the browser and the system use.";
const TOO_SHORT = "Voice input: nothing was heard. Hold the button while you speak, or slide up to lock.";
const NO_SPEECH =
  "Voice input: no speech was detected. Check the selected microphone and speak while recording.";

/** Errors that only mean a pause or an interruption: the dictation goes on in a new recognition. */
const TRANSIENT_ERRORS = new Set(["no-speech", "aborted"]);

const ERROR_REASONS: Record<string, string> = {
  "not-allowed": "microphone permission was denied",
  "service-not-allowed": "the browser does not allow speech recognition here",
  "audio-capture": "no microphone was found",
  network: "the speech service could not be reached",
  "language-not-supported": "the browser does not support Portuguese (Brazil)",
};

function isConstructor(value: unknown): value is RecognitionConstructor {
  return typeof value === "function";
}

/** The recognition constructor of a browser global, standard or prefixed, if it has one. */
export function getSpeechRecognition(scope: unknown): RecognitionConstructor | undefined {
  if (typeof scope !== "object" || scope === null) return undefined;
  if ("SpeechRecognition" in scope && isConstructor(scope.SpeechRecognition)) return scope.SpeechRecognition;
  if ("webkitSpeechRecognition" in scope && isConstructor(scope.webkitSpeechRecognition)) {
    return scope.webkitSpeechRecognition;
  }
  return undefined;
}

export function appendTranscript(current: string, spoken: string): string {
  const addition = spoken.trim();
  if (!addition) return current;
  if (!current || /\s$/.test(current)) return current + addition;
  return `${current} ${addition}`;
}

function failure(reason: string): string {
  return `Voice input failed: ${reason}.`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface Slot {
  recognition: Recognition;
  busy: boolean;
}

/**
 * One recognition per browser API for the whole app session, so the browser can keep what the user allowed.
 * Only an instance that reported its end is used again; one that was aborted or hangs is replaced.
 */
const slots = new WeakMap<RecognitionConstructor, Slot>();

function acquire(Constructor: RecognitionConstructor): Slot {
  const kept = slots.get(Constructor);
  if (kept && !kept.busy) return kept;
  const slot = { recognition: new Constructor(), busy: false };
  slots.set(Constructor, slot);
  return slot;
}

function discard(Constructor: RecognitionConstructor, slot: Slot): void {
  if (slots.get(Constructor) === slot) slots.delete(Constructor);
}

/**
 * Listens until `stop` or `cancel`: when the browser ends a recognition on its own (a pause, or iOS closing it),
 * another one is started and the text carries on.
 */
export function startDictation(Constructor: RecognitionConstructor, options: DictationOptions): Dictation {
  let active: Slot | undefined;
  let committed = "";
  let segment = "";
  let segmentStartedAt = 0;
  const startedAt = Date.now();
  let stoppedAfter = Number.POSITIVE_INFINITY;
  let startFailures = 0;
  let heardAudio = false;
  let heardSpeech = false;
  let noticed = false;
  let stopping = false;
  let ended = false;
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;

  function notify(notice: string): void {
    noticed = true;
    options.onError(notice);
  }

  function nothingHeard(): string {
    return heardAudio ? NO_SPEECH : NO_AUDIO;
  }

  function release(): Slot | undefined {
    const slot = active;
    if (!slot) return undefined;
    active = undefined;
    const { recognition } = slot;
    recognition.onaudiostart = null;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    committed = appendTranscript(committed, segment);
    segment = "";
    return slot;
  }

  /** Aborts the running recognition. It can be used again only if the browser then reports its end. */
  function drop(): void {
    const slot = release();
    if (!slot) return;
    slot.recognition.onend = () => {
      slot.busy = false;
    };
    try {
      slot.recognition.abort();
    } catch (error) {
      notify(failure(message(error)));
    }
  }

  function clearTimers(): void {
    clearTimeout(silenceTimer);
    clearTimeout(restartTimer);
    clearTimeout(stopTimer);
  }

  function finish(): void {
    if (ended) return;
    ended = true;
    clearTimers();
    drop();
    // A recognition that heard nothing may be broken: the next dictation gets a new one.
    if (!heardSpeech) {
      slots.delete(Constructor);
      if (!noticed) notify(stoppedAfter < SHORT_SEGMENT_MS ? TOO_SHORT : nothingHeard());
    }
    options.onEnd();
  }

  function segmentEnded(): void {
    const slot = release();
    if (slot) slot.busy = false;
    if (stopping) {
      finish();
      return;
    }
    if (Date.now() - segmentStartedAt < SHORT_SEGMENT_MS)
      restartTimer = setTimeout(restart, RESTART_DELAY_MS);
    else restart();
  }

  function open(): void {
    const slot = acquire(Constructor);
    const { recognition } = slot;
    recognition.lang = LANGUAGE;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onaudiostart = () => {
      heardAudio = true;
    };
    recognition.onresult = (event) => {
      if (ended) return;
      // Rebuilt from the whole list every time, so an interim result is replaced and never repeated.
      segment = Array.from(event.results).reduce(
        (text, result) => appendTranscript(text, result[0]?.transcript ?? ""),
        "",
      );
      if (!segment) return;
      heardAudio = true;
      heardSpeech = true;
      clearTimeout(silenceTimer);
      options.onText(appendTranscript(committed, segment));
    };
    recognition.onerror = (event) => {
      if (TRANSIENT_ERRORS.has(event.error)) return;
      notify(failure(ERROR_REASONS[event.error] ?? event.error));
      finish();
    };
    recognition.onend = segmentEnded;
    active = slot;
    slot.busy = true;
    segmentStartedAt = Date.now();
    try {
      recognition.start();
    } catch (error) {
      release();
      discard(Constructor, slot);
      throw error;
    }
  }

  function restart(): void {
    try {
      open();
      startFailures = 0;
    } catch (error) {
      startFailures++;
      if (startFailures < MAX_START_FAILURES) {
        restartTimer = setTimeout(restart, RESTART_DELAY_MS);
        return;
      }
      notify(failure(message(error)));
      finish();
    }
  }

  function stop(): void {
    if (ended || stopping) return;
    stopping = true;
    stoppedAfter = Date.now() - startedAt;
    clearTimers();
    if (!active) {
      finish();
      return;
    }
    // Some browsers (iOS among them) may never report the end of a stopped recognition.
    stopTimer = setTimeout(finish, STOP_TIMEOUT_MS);
    try {
      active.recognition.stop();
    } catch (error) {
      notify(failure(message(error)));
      finish();
    }
  }

  function cancel(): void {
    if (ended) return;
    ended = true;
    clearTimers();
    drop();
  }

  silenceTimer = setTimeout(() => notify(nothingHeard()), SILENCE_MS);
  try {
    try {
      open();
    } catch {
      // The kept instance may be in a bad state; `open` dropped it, so this one is new.
      open();
    }
  } catch (error) {
    notify(failure(message(error)));
    finish();
  }

  return { stop, cancel };
}
