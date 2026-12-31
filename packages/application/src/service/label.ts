import type { Actor, Place } from "@boros/kernel";
import { titleOf } from "../merge/change-text.ts";
import type { StreamReading } from "./streams-read.ts";

/** What stands for a stream in a list, before anyone opens it: a line that names it, and who asked. */
export type Label = {
  /** The first line of what was asked, as the record of its change is titled where the project is read. */
  readonly title: string;
  /** Whoever is behind the first event of the stream. It is boros itself when that is the system. */
  readonly askedBy: Actor | undefined;
};

/** The label of a stream, from its events. A stream whose first line says nothing goes by its name. */
export function labelOf({ id, history }: StreamReading): Label {
  const opened = history[0];
  const said = opened?.body;
  // unobservable: types: only the types need it, since one of these two events begins every stream, and both say what was asked
  const intent = said?.type === "StreamOpened" || said?.type === "StreamPlanned" ? said.intent : "";
  return { title: titleOf(id, intent), askedBy: opened?.meta.actor };
}

/** Where a stream is seen outside boros, as far as its log says: each place is there only when the log names it. */
export type Places = {
  /** Where the record of its change is, where its project is read: its pull request. */
  readonly record?: Place;
  /** Where its work was asked, when that was a place outside boros: its issue. */
  readonly askedIn?: Place;
};

/**
 * The places of a stream, from its events: the last place that the log names for the record of its
 * change, and where its first event says that it was asked. A name that looks like the one of an
 * issue says nothing.
 */
export function placesOf({ history, state }: StreamReading): Places {
  // Only the event of a request that boros plans names where it was asked, and any other is read as naming nowhere.
  const opened: { readonly type: string; readonly askedIn?: Place | undefined } | undefined =
    history[0]?.body;
  const askedIn = opened?.askedIn;
  return {
    ...(state.record === undefined ? {} : { record: state.record }),
    ...(askedIn === undefined ? {} : { askedIn }),
  };
}
