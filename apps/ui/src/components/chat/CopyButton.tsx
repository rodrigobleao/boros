import clsx from "clsx";
import { useId, useSyncExternalStore } from "react";
import { announcement, copies, copyLabel } from "../../lib/clipboard";

/** `name` is what the button copies, for a reader that cannot see where it sits. */
export function CopyButton({ text, name, className }: { text: string; name: string; className?: string }) {
  const id = useId();
  const label = copyLabel(useSyncExternalStore(copies.subscribe, copies.snapshot), id);
  return (
    <button
      type="button"
      aria-label={label === "Copy" ? `Copy ${name}` : label}
      onClick={() => void copies.copy(id, text)}
      className={clsx(
        "copy-button min-h-6 min-w-6 rounded-md border border-border bg-surface px-2 text-xs text-muted hover:text-hover hover:border-hover transition-colors",
        className,
      )}
    >
      {label}
    </button>
  );
}

/** Says the result of a copy aloud. It stays mounted, so screen readers notice its text change. */
export function CopyStatus() {
  return (
    <span role="status" className="sr-only">
      {announcement(useSyncExternalStore(copies.subscribe, copies.snapshot))}
    </span>
  );
}
