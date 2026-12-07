import clsx from "clsx";
import type { ReactElement } from "react";
import { ARMABLE, type ArmableCommand } from "../../lib/composer-command";

export const commandLabel = (command: ArmableCommand): string =>
  command.charAt(0).toUpperCase() + command.slice(1);

export const optionId = (menuId: string, command: ArmableCommand): string => `${menuId}-${command}`;

/** The armed command, shown above the textarea with a way to remove it. */
export function CommandChip({
  command,
  onRemove,
}: {
  command: ArmableCommand;
  onRemove: () => void;
}): ReactElement {
  return (
    <span className="flex items-center gap-1 self-start rounded-full border border-accent bg-accent-soft py-1 pr-1 pl-3 text-sm">
      {commandLabel(command)}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${commandLabel(command)}`}
        className="flex h-6 w-6 items-center justify-center rounded-full hover:text-hover transition-colors"
      >
        <span aria-hidden="true">×</span>
      </button>
    </span>
  );
}

/** The commands offered after typing "/"; the textarea keeps the focus and drives the active option. */
export function SlashMenu({
  id,
  active,
  help,
  onPick,
}: {
  id: string;
  active: ArmableCommand;
  help: Record<ArmableCommand, string>;
  onPick: (command: ArmableCommand) => void;
}): ReactElement {
  return (
    <div
      id={id}
      role="listbox"
      aria-label="Commands"
      className="flex flex-col rounded-xl border border-border bg-surface p-1"
    >
      {ARMABLE.map((command) => (
        <button
          key={command}
          id={optionId(id, command)}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={command === active}
          // Keeps the focus, and the phone's keyboard, in the textarea.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(command)}
          className={clsx(
            "flex gap-3 rounded-lg px-3 py-2 text-left text-sm",
            command === active ? "bg-accent-soft" : "hover:text-hover",
          )}
        >
          <span className="font-semibold">{command}</span>
          <span className="text-muted">{help[command]}</span>
        </button>
      ))}
    </div>
  );
}
