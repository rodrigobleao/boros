import clsx from "clsx";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { createMicController, IDLE, type MicController, type MicView } from "../lib/mic-gesture";
import { getSpeechRecognition, type RecognitionConstructor } from "../lib/speech";

interface Props {
  disabled: boolean;
  value: string;
  onChange: (text: string) => void;
  onNotice: (message: string) => void;
  onRecording: (recording: boolean) => void;
}

/** Push-to-talk dictation into the message field; renders nothing in a browser without speech recognition. */
export function MicButton(props: Props) {
  const Recognition = getSpeechRecognition(window);
  return Recognition ? <Microphone {...props} Recognition={Recognition} /> : null;
}

function Microphone({ Recognition, ...props }: Props & { Recognition: RecognitionConstructor }) {
  const [view, setView] = useState<MicView>(IDLE);
  const latest = useRef(props);
  latest.current = props;
  const [mic] = useState<MicController>(() =>
    createMicController(Recognition, {
      read: () => latest.current.value,
      write: (text) => latest.current.onChange(text),
      notice: (message) => latest.current.onNotice(message),
      change: (next) => {
        setView(next);
        latest.current.onRecording(next.recording);
      },
    }),
  );
  const { disabled } = props;

  useEffect(() => () => mic.dispose(), [mic]);

  useEffect(() => {
    if (disabled) {
      mic.dispose();
      return;
    }
    const down = (e: KeyboardEvent) => mic.keyDown(e);
    const up = (e: KeyboardEvent) => mic.keyUp(e);
    const blur = () => mic.blur();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [mic, disabled]);

  function press(e: PointerEvent<HTMLButtonElement>) {
    // Keeps the long press from selecting text or moving focus, and the slide reporting to this button.
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    mic.pointerDown(e);
  }

  const locked = view.phase === "locked";
  const dictating = view.phase !== "idle";
  const label = locked ? "Stop dictation" : "Hold to dictate (Option+Space)";
  return (
    <div className="relative flex">
      {view.phase === "held" && (
        <div
          className="pointer-events-none absolute right-0 bottom-full mb-3 flex flex-col items-end gap-2 whitespace-nowrap text-sm"
          role="status"
        >
          <span
            className="flex flex-col items-center rounded-full border border-border bg-surface px-3 py-2"
            style={{ transform: `translateY(${-view.lock * 12}px)` }}
          >
            <svg
              viewBox="0 0 24 24"
              className={clsx("h-5 w-5", view.lock > 0.5 ? "text-accent" : "text-muted")}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <rect x="5" y="11" width="14" height="9" rx="2" />
              <path d="M8 11V8a4 4 0 0 1 8 0v3" />
            </svg>
            <span className="text-muted">↑ Slide up to lock</span>
          </span>
          <span
            className="rounded-full border border-border bg-surface px-3 py-1 text-muted"
            style={{ opacity: 1 - view.cancel * 0.6 }}
          >
            ← Slide left to cancel
          </span>
        </div>
      )}
      <button
        type="button"
        disabled={disabled}
        onPointerDown={press}
        onPointerMove={(e) => mic.pointerMove(e)}
        onPointerUp={(e) => mic.pointerUp(e)}
        onPointerCancel={(e) => mic.pointerCancel(e)}
        onLostPointerCapture={(e) => mic.pointerCancel(e)}
        onClick={(e) => {
          // Pointer presses are handled above; a click without one comes from the keyboard or a screen reader.
          if (e.detail === 0) mic.activate();
        }}
        onContextMenu={(e) => e.preventDefault()}
        aria-label={label}
        aria-pressed={dictating}
        title={label}
        className={clsx(
          "flex min-w-11 touch-none select-none items-center justify-center rounded-xl border [-webkit-touch-callout:none] disabled:opacity-40 transition-colors",
          dictating
            ? "mic-pulse border-danger bg-danger text-on-danger"
            : "border-border bg-input enabled:hover:text-hover enabled:hover:border-hover",
        )}
      >
        <svg
          viewBox="0 0 24 24"
          className="h-5 w-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          {locked ? (
            <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />
          ) : (
            <>
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </>
          )}
        </svg>
      </button>
    </div>
  );
}
