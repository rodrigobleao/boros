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
  onText: (text: string) => void;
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
  "no-speech": "no speech was heard",
  "language-not-supported": "the browser's language is not supported",
  aborted: "listening was interrupted",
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

export function startDictation(Constructor: RecognitionConstructor, options: DictationOptions): Dictation {
  let recognition: Recognition | undefined;

  function cancel(): void {
    if (!recognition) return;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    recognition.abort();
    recognition = undefined;
  }

  function end(): void {
    if (!recognition) return;
    cancel();
    options.onEnd();
  }

  function fail(reason: string): void {
    options.onError(failure(reason));
    end();
  }

  try {
    recognition = new Constructor();
    recognition.lang = options.language;
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result?.isFinal && result[0]) options.onText(result[0].transcript);
      }
    };
    recognition.onerror = (event) => fail(ERROR_REASONS[event.error] ?? event.error);
    recognition.onend = end;
    recognition.start();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    options.onError(failure(reason));
    cancel();
    options.onEnd();
  }

  return { stop: () => recognition?.stop(), cancel };
}
