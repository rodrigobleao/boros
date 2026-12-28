import { type Places, type ProjectConfig, placesOf, streamOf } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { compose } from "../commands/compose.ts";
import { historyLines } from "../history/history.ts";
import type { TestInstallation } from "./installation.ts";

/** What starts every line of a history: when the event happened. */
const WHEN = /^\S+ {2}/;

/** Where a stream is seen outside boros, as a boros over the installation reads it from its log. */
export type Seen = {
  /** What `boros history` says of where the record of its change is, each time the log says so, without when. */
  readonly said: string[];
  readonly places: Places;
};

/** Reads a stream of an installation as a new boros over its data folder would, and closes the store. */
export async function seenOf(
  installed: TestInstallation,
  project: ProjectConfig,
  stream: string,
): Promise<Seen> {
  const app = compose({ ...installed, project });
  try {
    const reading = await streamOf(app, project, StreamIdSchema.parse(stream));
    if (!reading) throw new Error(`The stream ${stream} is not found.`);
    const lines = historyLines(reading.history).map((line) => line.replace(WHEN, ""));
    return { said: lines.filter((line) => line.startsWith("change recorded")), places: placesOf(reading) };
  } finally {
    await app.store.close();
  }
}
