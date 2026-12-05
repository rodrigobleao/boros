import type { QuestionGroup } from "@boros/shared";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { isOutsideTap } from "../lib/card-details";
import {
  chooseCombination,
  chooseOption,
  currentStep,
  type FormState,
  goBack,
  goNext,
  missingQuestions,
  reviewLines,
  type Step,
  sendAnswers,
  startForm,
  stepsOf,
  writeOther,
} from "../lib/questions";

const PRIMARY =
  "rounded-lg bg-accent px-3 py-1 text-on-accent disabled:opacity-50 hover:bg-accent-hover transition-colors";

const SECONDARY =
  "rounded-lg border border-border px-3 py-1 disabled:opacity-50 hover:text-hover hover:border-hover transition-colors";

const CHOICE = "w-full rounded-lg border border-border px-3 py-2 text-left";

/** The 'Answer' button of a message with questions, and the pop-up it opens. Closing it keeps the answers. */
export function Questions({
  sessionId,
  groups,
  disabled,
}: {
  sessionId: string;
  groups: QuestionGroup[];
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(startForm);
  return (
    <>
      <button type="button" disabled={disabled} onClick={() => setOpen(true)} className={`mt-2 ${PRIMARY}`}>
        Answer
      </button>
      {open && (
        <QuestionsDialog
          sessionId={sessionId}
          groups={groups}
          state={state}
          onChange={setState}
          onClose={() => setOpen(false)}
          onSent={() => {
            setOpen(false);
            setState(startForm());
          }}
        />
      )}
    </>
  );
}

function QuestionsDialog({
  sessionId,
  groups,
  state,
  onChange,
  onClose,
  onSent,
}: {
  sessionId: string;
  groups: QuestionGroup[];
  state: FormState;
  onChange: (state: FormState) => void;
  onClose: () => void;
  onSent: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog?.open) dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const steps = stepsOf(groups);
  const step = currentStep(groups, state);
  const missing = missingQuestions(groups, state.answers);

  async function send() {
    setBusy(true);
    setNotice(null);
    const result = await sendAnswers(sessionId, groups, state.answers, api);
    setBusy(false);
    if (result.kind === "sent") onSent();
    else setNotice(result.notice);
  }

  const titleId = `questions-${sessionId}-title`;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard closes a modal dialog with Esc (onClose)
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // Esc closes the dialog natively. The event arrives later, so one from a dialog reopened meanwhile is stale.
      onClose={() => {
        if (!ref.current?.open) onClose();
      }}
      onClick={(e) => {
        if (isOutsideTap(e)) onClose();
      }}
      className="m-0 h-dvh max-h-none w-full max-w-none bg-surface p-0 text-sm text-text backdrop:bg-shadow sm:m-auto sm:h-fit sm:max-h-[85vh] sm:max-w-xl sm:rounded-xl sm:border sm:border-border"
    >
      <div className="flex h-full max-h-[inherit] flex-col">
        <header className="flex items-start gap-3 border-b border-border p-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-lg font-semibold break-words">
              {step.kind === "review" ? "Review" : step.group.title}
            </h2>
            <p className="text-muted">
              Step {state.step + 1} of {steps.length}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={SECONDARY}>
            ✕
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <StepBody groups={groups} step={step} state={state} onChange={onChange} />
        </div>
        <footer className="border-t border-border px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {step.kind === "review" && missing.length > 0 && (
            <p className="mb-2 text-danger">Missing an answer: {missing.join("; ")}</p>
          )}
          {notice && (
            <p role="alert" className="mb-2 text-danger">
              {notice}
            </p>
          )}
          <div className="flex justify-between gap-2">
            <button
              type="button"
              disabled={state.step === 0}
              onClick={() => onChange(goBack(state))}
              className={SECONDARY}
            >
              Back
            </button>
            {step.kind === "review" ? (
              <button
                key="send"
                type="button"
                disabled={busy || missing.length > 0}
                onClick={() => void send()}
                className={PRIMARY}
              >
                Send
              </button>
            ) : (
              <button
                key="next"
                type="button"
                onClick={() => onChange(goNext(groups, state))}
                className={PRIMARY}
              >
                Next
              </button>
            )}
          </div>
        </footer>
      </div>
    </dialog>
  );
}

function StepBody({
  groups,
  step,
  state,
  onChange,
}: {
  groups: QuestionGroup[];
  step: Step;
  state: FormState;
  onChange: (state: FormState) => void;
}) {
  if (step.kind === "combinations") {
    return (
      <ul className="flex flex-col gap-2">
        {step.group.combinations.map((c, i) => (
          <li key={c.name}>
            <button
              type="button"
              onClick={() => onChange(chooseCombination(groups, state, step.groupIndex, i))}
              className={`${CHOICE} hover:text-hover hover:border-hover transition-colors`}
            >
              {c.name}
            </button>
          </li>
        ))}
      </ul>
    );
  }

  if (step.kind === "review") {
    return (
      <dl className="flex flex-col gap-3">
        {reviewLines(groups, state.answers).map((line) => (
          <div key={line.id}>
            <dt className="text-muted break-words">{line.question}</dt>
            <dd className={line.answer === null ? "text-danger" : "break-words"}>
              {line.answer ?? "No answer"}
            </dd>
          </div>
        ))}
      </dl>
    );
  }

  const { question } = step;
  const answer = state.answers[question.id];
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-3 font-semibold whitespace-pre-wrap break-words">
        {step.number}. {question.text}
      </legend>
      {question.options.map((option, i) => (
        <label
          // biome-ignore lint/suspicious/noArrayIndexKey: options are static and answered by position
          key={i}
          className={`${CHOICE} flex gap-3 has-checked:bg-selected`}
        >
          <input
            type="radio"
            name={question.id}
            checked={answer !== undefined && "option" in answer && answer.option === i}
            onChange={() => onChange(chooseOption(state, question.id, i))}
            className="accent-accent"
          />
          <span className="min-w-0 flex-1 break-words">
            {option.label}
            {i === question.recommended && (
              <span className="ml-2 rounded-full bg-accent-soft px-2 py-0.5 text-xs">Recommended</span>
            )}
            {option.detail && <span className="block whitespace-pre-wrap text-muted">{option.detail}</span>}
            {i === question.recommended && <span className="block text-muted">Why: {question.reason}</span>}
          </span>
        </label>
      ))}
      <label className="flex flex-col gap-1">
        <span className="text-muted">Other</span>
        <input
          value={answer !== undefined && "other" in answer ? answer.other : ""}
          onChange={(e) => onChange(writeOther(state, question.id, e.target.value))}
          placeholder="Your own answer"
          className="w-full rounded-lg border border-border bg-input px-3 py-2"
        />
      </label>
    </fieldset>
  );
}
