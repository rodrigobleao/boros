import { type ReactNode, useEffect, useId, useRef } from "react";
import { isOutsideTap } from "../lib/card-details";
import { returnFocus, trapTab } from "../lib/modal";

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';

/** A labelled modal dialog: focus stays inside, Esc closes it, and focus returns to what opened it. */
export function Modal({
  title,
  onClose,
  returnTo,
  children,
}: {
  title: string;
  onClose: () => void;
  /** What takes focus on closing; by default what had it when the dialog opened. */
  returnTo?: () => HTMLElement | null;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const target = useRef(returnTo);
  target.current = returnTo;
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog?.open) dialog?.showModal();
    return () => {
      dialog?.close();
      returnFocus(target.current?.(), opener);
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // The browser may close it on its own; an event from a dialog reopened meanwhile is stale.
      onClose={() => {
        if (!ref.current?.open) onClose();
      }}
      onClick={(e) => {
        if (isOutsideTap(e)) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Tab") return;
        const inside = [...(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
        // Elements inside a closed <details> cannot take focus.
        const visible = inside.filter((el) => el.getClientRects().length > 0);
        const next = trapTab(visible, document.activeElement, e.shiftKey);
        if (!next) return;
        e.preventDefault();
        next.focus();
      }}
      className="m-0 h-dvh max-h-none w-full max-w-none bg-surface p-0 text-sm text-text backdrop:bg-shadow sm:m-auto sm:h-fit sm:max-h-[85vh] sm:max-w-2xl sm:rounded-xl sm:border sm:border-border"
    >
      <div className="flex h-full max-h-[inherit] flex-col">
        <header className="flex items-start gap-3 border-b border-border p-4">
          <h2 id={titleId} className="min-w-0 flex-1 text-lg font-semibold break-words">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg border border-border px-3 py-1 hover:text-hover hover:border-hover transition-colors"
          >
            ✕
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {children}
        </div>
      </div>
    </dialog>
  );
}
