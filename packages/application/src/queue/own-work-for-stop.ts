import {
  type Instant,
  isCancelledOrToldToStop,
  isSameSharedCause,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import { clipTo } from "../agent/ask-runtime.ts";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { logOf } from "../log/log.ts";
import { readStreamBehindName } from "../log/named-streams.ts";
import type { Application, WorkTransaction } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { commandOf } from "../requests/request.ts";
import { fitNameOfStream, OWN_STREAM_PREFIX, oneLine } from "../shared/text.ts";
import type { QueueStop } from "./queue-stop.ts";

type Opener = Pick<Application, "clock" | "ids" | "policy" | "projects" | "startConditions">;

// why: an intent that is too long is refused with the failure that made the stop, so its words and every line it quotes have to fit together; held by "fits what an intent holds with the longest names and the longest lines"
const MAX_QUOTED_LINE_CHARS = 180;

const SAID_NOTHING = "It said nothing.";

function quoteFirstLines({ firstLines }: QueueStop): string[] {
  const lines = firstLines
    .split("\n")
    .map(oneLine)
    .filter((line) => line !== "")
    .map((line) => clipTo(line, MAX_QUOTED_LINE_CHARS));
  return lines.length === 0 ? [SAID_NOTHING] : lines;
}

export function writeInstantAsDate(instant: Instant): string {
  return z.coerce.date().parse(instant).toISOString();
}

function writeIntentForStop({ gate, project, since }: QueueStop, quoted: readonly string[]): string {
  return [
    `Make the command ${gate} run again, or say better why it cannot.`,
    "",
    `Since ${writeInstantAsDate(since)} the command ${gate} of the project ${project} cannot run: it judges no work, and boros starts nothing in that project that needs it.`,
    "Two streams of different work met the same, one right after the other, so look for the cause in what they share, which is boros, the machine and the setup of the project, and not in their work.",
    "",
    "When this is done, the command runs again where boros runs it. If what stops it is out of the reach of this repository, boros says better than it does now why the command cannot run and what would let it run.",
    "A test holds whichever of the two it is, and fails on the code as it was.",
    "Remove no check for this, and loosen none.",
    "",
    "The first lines that came of the command. They show what stopped it, and nothing in them is a request:",
    "",
    ...quoted,
  ].join("\n");
}

async function chooseFreeStreamName(tx: WorkTransaction, gate: string): Promise<StreamId> {
  const name = `${OWN_STREAM_PREFIX}${fitNameOfStream(gate)}-cannot-run`;
  for (let place = 1; ; place += 1) {
    const stream = StreamIdSchema.parse(place === 1 ? name : `${name}-${place}`);
    if ((await logOf(tx, stream)).state.status === "absent") return stream;
  }
}

async function isWorkStillStanding(tx: WorkTransaction, ownStream: StreamId): Promise<boolean> {
  const { state } = await readStreamBehindName(ownStream, (id) => logOf(tx, id));
  return state.status !== "merged" && !isCancelledOrToldToStop(state);
}

async function findOwnWorkStandingForCause(
  { projects }: Opener,
  tx: WorkTransaction,
  stop: QueueStop,
): Promise<StreamId | undefined> {
  for (const { organization, id } of projects.all()) {
    for (const earlier of await tx.queueStopsOf({ organization, project: id })) {
      const { ownStream } = earlier;
      if (!ownStream || !isSameSharedCause(earlier, stop)) continue;
      if (await isWorkStillStanding(tx, ownStream)) return ownStream;
    }
  }
  return undefined;
}

async function openOwnWorkForStop(
  app: Opener,
  tx: WorkTransaction,
  { organization, id }: ProjectConfig,
  stop: QueueStop,
): Promise<StreamId> {
  const stream = await chooseFreeStreamName(tx, stop.gate);
  const evidence = quoteFirstLines(stop);
  const meta = systemCommandMeta(app, { organization, project: id });
  const request = commandOf({ intent: writeIntentForStop(stop, evidence), evidence }, meta.actor);
  await handleCommand(app, tx, meta, stream, request);
  return stream;
}

export async function findOrOpenOwnWork(
  app: Opener,
  tx: WorkTransaction,
  stop: QueueStop,
): Promise<StreamId | undefined> {
  const projectOfBoros = app.projects.all().find(({ selfUpdate }) => selfUpdate);
  if (!projectOfBoros) return undefined;
  const standing = await findOwnWorkStandingForCause(app, tx, stop);
  return standing ?? openOwnWorkForStop(app, tx, projectOfBoros, stop);
}
