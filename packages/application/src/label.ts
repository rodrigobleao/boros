import type { Actor } from "@boros/kernel";
import { titleOf } from "./change-text.ts";
import type { StreamReading } from "./front.ts";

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
  // unobservable: only the types need it, since one of these two events begins every stream, and both say what was asked
  const intent = said?.type === "StreamOpened" || said?.type === "StreamPlanned" ? said.intent : "";
  return { title: titleOf(id, intent), askedBy: opened?.meta.actor };
}
