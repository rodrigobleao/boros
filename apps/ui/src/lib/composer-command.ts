/** The commands that take an argument: the user arms one, writes the argument and sends both. */
export const ARMABLE = ["bite", "strike", "milk"] as const;
export type ArmableCommand = (typeof ARMABLE)[number];

export function isArmable(command: string): command is ArmableCommand {
  return (ARMABLE as readonly string[]).includes(command);
}

export interface Composer {
  text: string;
  armed: ArmableCommand | null;
  /** The active option of the slash menu, or null while it is closed. */
  menu: number | null;
}

export const EMPTY: Composer = { text: "", armed: null, menu: null };

/** Open with a starter text for the user to finish; what they already wrote stays. */
export function prefill(state: Composer, starter: string): Composer {
  return state.text === "" ? { ...state, text: starter } : state;
}

/** The user changed the text: a "/" typed into an empty composer opens the menu, anything else closes it. */
export function type(state: Composer, text: string): Composer {
  return { ...state, text, menu: state.text === "" && text === "/" ? 0 : null };
}

/** The command the slash menu would arm, or null while it is closed. */
export function activeOption(state: Composer): ArmableCommand | null {
  return state.menu === null ? null : (ARMABLE[state.menu] ?? null);
}

/** Arm a command; an open menu's "/" goes away with the menu. */
export function pick(state: Composer, command: ArmableCommand): Composer {
  return { text: state.menu === null ? state.text : "", armed: command, menu: null };
}

export function disarm(state: Composer): Composer {
  return { ...state, armed: null };
}

/** A tap on a command button: arms it, switches to it, or disarms it when it was already armed. */
export function toggle(state: Composer, command: ArmableCommand): Composer {
  return state.armed === command ? disarm(state) : pick(state, command);
}

export interface Key {
  key: string;
  shiftKey: boolean;
  repeat: boolean;
  isComposing: boolean;
}

export interface KeyResult {
  state: Composer;
  /** The composer used the key: the textarea must not. */
  handled: boolean;
  send: boolean;
}

export function keyDown(state: Composer, e: Key): KeyResult {
  const ignored = { state, handled: false, send: false };
  const used = (next: Composer) => ({ state: next, handled: true, send: false });
  if (e.isComposing) return ignored;
  const option = activeOption(state);
  const { menu } = state;
  if (menu !== null && option) {
    const move = (by: number) => used({ ...state, menu: (menu + by + ARMABLE.length) % ARMABLE.length });
    if (e.key === "ArrowDown") return move(1);
    if (e.key === "ArrowUp") return move(-1);
    if (e.key === "Escape") return used({ ...state, menu: null });
    if (e.key === "Enter" && !e.shiftKey) return used(pick(state, option));
  }
  if (e.key === "Enter" && !e.shiftKey) return { state, handled: true, send: true };
  // A held Backspace that is deleting text must not go on to remove the chip.
  if (e.key === "Backspace" && state.armed && state.text === "" && !e.repeat) return used(disarm(state));
  return ignored;
}

export type Outgoing = { kind: "message"; text: string } | { kind: "bite"; arg?: string };

/** What sending the composer does, or null when there is nothing to send. */
export function outgoing(state: Composer): Outgoing | null {
  const text = state.text.trim();
  if (state.armed === "bite") return text ? { kind: "bite", arg: text } : { kind: "bite" };
  if (state.armed) return { kind: "message", text: text ? `${state.armed} ${text}` : state.armed };
  return text ? { kind: "message", text } : null;
}

/** Clear what was sent, keeping whatever the user changed while it was on its way. */
export function settle(state: Composer, sent: Composer): Composer {
  return {
    text: state.text === sent.text ? "" : state.text,
    armed: state.armed === sent.armed ? null : state.armed,
    menu: null,
  };
}
