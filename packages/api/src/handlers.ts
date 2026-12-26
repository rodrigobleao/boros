import { createHash } from "node:crypto";
import {
  type Asker,
  askForWork,
  boardOf,
  CursorSchema,
  type Once,
  type ProjectConfig,
  ReportDaysSchema,
  type RequestResult,
  reportOn,
  type StreamReading,
  streamOf,
  summaryOver,
  WorkRequestSchema,
} from "@boros/application";
import { type StreamId, StreamIdSchema } from "@boros/kernel";
import { z } from "zod";
import { ACCEPTED, DERIVED_ID_CHARS, OK } from "./constants.ts";
import { conflict, notFound, type Problem } from "./problem.ts";
import type { Call, Reply } from "./route.ts";
import { StreamViewSchema, viewOf } from "./views.ts";

export const SubmittedSchema = z.object({
  stream: StreamIdSchema,
  /** `duplicate` when this very request was already received: nothing happened the second time. */
  result: z.enum(["accepted", "duplicate"]),
});

export function projectOf(call: Call): ProjectConfig {
  if (!call.project) throw notFound("project");
  return call.project;
}

/** Who asks, and of which project: the holder of the token, in the project that the path names. */
export function askerOf(call: Call): Asker {
  return { project: projectOf(call), actor: call.caller };
}

/** The id that a text always gets: the start of its digest, which is long enough for no two to meet. */
function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, DERIVED_ID_CHARS);
}

/** What makes the call safe to send twice, when the client gave a key for it. */
export function onceOf(call: Call): Once | undefined {
  return call.idempotencyKey === undefined ? undefined : { key: call.idempotencyKey, digest };
}

type RefusedResult = Exclude<RequestResult, { readonly kind: "accepted" | "duplicate" }>;

function problemOfRefusedRequest(stream: StreamId, result: RefusedResult): Problem {
  switch (result.kind) {
    case "after_refused":
      return notFound(`stream ${result.name} that this request may come after`);
    case "replaced_not_found":
      return notFound(`stream ${result.name} that this request may replace`);
    case "replaced_not_cancelled":
      return conflict(
        `This request may not replace ${result.name}, which was neither cancelled nor told to stop.`,
      );
    case "cycle_refused": {
      const { name, replaced } = result;
      const why = name === replaced ? "" : `, which waits on ${replaced} itself or through other streams`;
      return conflict(`This request may not replace ${replaced} and come after ${name}${why}.`);
    }
    case "refused":
    case "rejected":
      return conflict(
        `There is already a stream named ${stream}. Choose another name, or leave the name out.`,
      );
  }
}

export async function submitWork(call: Call): Promise<Reply> {
  const asker = askerOf(call);
  const request = WorkRequestSchema.parse(call.body);
  const { stream, result } = await askForWork(call.app, asker, request, onceOf(call));
  if (result.kind !== "accepted" && result.kind !== "duplicate") {
    throw problemOfRefusedRequest(stream, result);
  }
  if (result.kind === "accepted") call.onWork();
  return { status: result.kind === "accepted" ? ACCEPTED : OK, body: { stream, result: result.kind } };
}

/** The streams of a project, each with what a card shows, and the cursor to follow them from on its feed. */
export const BoardSchema = z.object({ cursor: CursorSchema, streams: z.array(StreamViewSchema) });

export async function listStreams(call: Call): Promise<Reply> {
  const { cursor, streams } = await boardOf(call.app, projectOf(call));
  return { status: OK, body: { cursor, streams: streams.map(viewOf) } };
}

/** A stream of the project of the call. A stream of another project is not found. */
export async function readingIn(call: Call, stream: StreamId): Promise<StreamReading> {
  const reading = await streamOf(call.app, projectOf(call), stream);
  if (!reading) throw notFound("stream");
  return reading;
}

export function streamIn(call: Call): StreamId {
  const named = StreamIdSchema.safeParse(call.params["stream"]);
  if (!named.success) throw notFound("stream");
  return named.data;
}

export async function showStream(call: Call): Promise<Reply> {
  return { status: OK, body: viewOf(await readingIn(call, streamIn(call))) };
}

export async function listEvents(call: Call): Promise<Reply> {
  return { status: OK, body: { events: (await readingIn(call, streamIn(call))).history } };
}

export const ReportQuerySchema = z.strictObject({
  /** How many of the last days to report on. Left out, all the work of the project. */
  days: ReportDaysSchema.optional(),
});

/** How the work of a project went, from its events. */
export async function reportWork(call: Call): Promise<Reply> {
  const { days } = ReportQuerySchema.parse(call.query);
  return { status: OK, body: await reportOn(call.app, projectOf(call), days) };
}

export const DEFAULT_SUMMARY_DAYS = 1;

export const SummaryQuerySchema = z.strictObject({
  /** How many of the last days to summarize. */
  days: ReportDaysSchema.default(DEFAULT_SUMMARY_DAYS),
});

/** What boros did over the last days, from its events, for a person to read. */
export async function summarizeWork(call: Call): Promise<Reply> {
  const { days } = SummaryQuerySchema.parse(call.query);
  return { status: OK, body: await summaryOver(call.app, projectOf(call), days) };
}
