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
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: { readonly error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type RecognitionConstructor = new () => Recognition;

export interface DictationOptions {
  language: string;
  /** A phrase became final. */
  onText: (text: string) => void;
  /** The phrase still being recognised, replacing the previous one; empty when nothing is pending. */
  onInterim: (text: string) => void;
  /** Something the user must know. Listening goes on unless `onEnd` follows. */
  onError: (reason: string) => void;
  onEnd: () => void;
}

export interface Dictation {
  /** Stops listening; what was already said may still arrive before `onEnd`. */
  stop(): void;
  /** Drops the recognition: no callback runs afterwards. */
  cancel(): void;
}

const ERROR_REASONS: Record<string, string> = {
  "not-allowed": "microphone permission was denied",
  "service-not-allowed": "the browser does not allow speech recognition here",
  "audio-capture": "no microphone was found",
  network: "the speech service could not be reached",
  "language-not-supported": "the browser's language is not supported",
};

/** After this long without a result, say so instead of leaving a silent listening button. */
const SILENCE_MS = 10_000;
const RESTART_DELAY_MS = 250;
/** How long a stopped recognition may take to hand over its last results. */
const STOP_TIMEOUT_MS = 3000;
/** A recognition that ends sooner than this, with nothing heard, counts towards giving up. */
const SHORT_RUN_MS = 1000;
const MAX_SHORT_RUNS = 5;
const SILENCE_NOTICE =
  "Voice input: no speech heard yet. Still listening; check which microphone the browser uses, or tap the microphone to stop.";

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

export interface MessageField {
  read(): string;
  write(value: string): void;
}

/**
 * Keeps dictated text at the end of a message field: interim text is shown after what is there and replaced by
 * the final text. If the user removes the interim text or types after it, the field is theirs and the rest of
 * that phrase is dropped, so nothing comes back or appears twice.
 */
export function dictationField(field: MessageField): Pick<DictationOptions, "onText" | "onInterim"> {
  let committed = "";
  let shown = "";
  let pending = false;
  let dropping = false;

  /** Takes in what the user changed since the last write. */
  function sync(): void {
    const current = field.read();
    if (!pending) {
      committed = current;
    } else if (current !== shown) {
      const interim = shown.slice(committed.length);
      if (current.endsWith(interim)) {
        committed = current.slice(0, -interim.length);
      } else {
        committed = current;
        pending = false;
        dropping = true;
      }
    }
    shown = current;
  }

  function show(value: string): void {
    shown = value;
    field.write(value);
  }

  return {
    onText(text) {
      sync();
      if (dropping) {
        dropping = false;
        return;
      }
      committed = appendTranscript(committed, text);
      pending = false;
      show(committed);
    },
    onInterim(text) {
      sync();
      if (!text.trim()) {
        dropping = false;
        if (pending) show(committed);
        pending = false;
      } else if (!dropping) {
        pending = true;
        show(appendTranscript(committed, text));
      }
    },
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Listens until `stop` or `cancel`. Browsers end a recognition on their own (iOS does at a pause), so a new one
 * is started for as long as the dictation is on.
 */
export function startDictation(Constructor: RecognitionConstructor, options: DictationOptions): Dictation {
  let recognition: Recognition | undefined;
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let interim = "";
  let stopping = false;
  let warned = false;
  let shortRuns = 0;

  function release(): void {
    if (!recognition) return;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    recognition = undefined;
  }

  function cancel(): void {
    clearTimeout(silenceTimer);
    clearTimeout(restartTimer);
    clearTimeout(stopTimer);
    const active = recognition;
    release();
    active?.abort();
  }

  /** Keeps a phrase the browser never marked as final. */
  function commit(): void {
    if (!interim) return;
    const text = interim;
    interim = "";
    options.onText(text);
    options.onInterim("");
  }

  function end(): void {
    commit();
    cancel();
    options.onEnd();
  }

  function fail(reason: string): void {
    options.onError(`Voice input failed: ${reason}.`);
    end();
  }

  function warnSilence(): void {
    if (warned) return;
    warned = true;
    options.onError(SILENCE_NOTICE);
  }

  function awaitSpeech(): void {
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(warnSilence, SILENCE_MS);
  }

  function receive(event: RecognitionResultEvent, done: number): number {
    let next = done;
    let pending = "";
    for (let i = done; i < event.results.length; i++) {
      const result = event.results[i];
      if (!result?.[0]) continue;
      if (!result.isFinal) {
        pending = appendTranscript(pending, result[0].transcript);
      } else if (i >= event.resultIndex) {
        interim = "";
        options.onText(result[0].transcript);
        next = i + 1;
      }
    }
    interim = pending;
    options.onInterim(pending);
    return next;
  }

  function listen(): void {
    const startedAt = Date.now();
    let heard = false;
    /** Results before this index have been delivered as final. */
    let done = 0;
    try {
      const current = new Constructor();
      recognition = current;
      current.lang = options.language;
      current.continuous = true;
      current.interimResults = true;
      current.onresult = (event) => {
        heard = true;
        warned = false;
        if (!stopping) awaitSpeech();
        done = receive(event, done);
      };
      current.onerror = (event) => {
        // The browser ends the recognition after either one, and `onend` decides what happens next.
        if (event.error === "aborted") return;
        if (event.error === "no-speech") {
          if (!stopping) warnSilence();
          return;
        }
        fail(ERROR_REASONS[event.error] ?? event.error);
      };
      current.onend = () => {
        if (stopping) {
          end();
          return;
        }
        commit();
        release();
        shortRuns = !heard && Date.now() - startedAt < SHORT_RUN_MS ? shortRuns + 1 : 0;
        if (shortRuns >= MAX_SHORT_RUNS) fail("the browser keeps ending speech recognition");
        else restartTimer = setTimeout(listen, RESTART_DELAY_MS);
      };
      current.start();
    } catch (error) {
      fail(describeError(error));
    }
  }

  function stop(): void {
    if (stopping) return;
    stopping = true;
    clearTimeout(silenceTimer);
    clearTimeout(restartTimer);
    if (!recognition) {
      end();
      return;
    }
    stopTimer = setTimeout(end, STOP_TIMEOUT_MS);
    recognition.stop();
  }

  awaitSpeech();
  listen();

  return { stop, cancel };
}
