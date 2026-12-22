import { type StoredEvent, WorkReportSchema, WorkSummarySchema } from "@boros/application";
import { CommandMetaSchema, EventMetaSchema, StreamEventSchema, StreamIdSchema } from "@boros/kernel";
import { z } from "zod";
import { ACCEPTED, OK } from "./constants.ts";
import {
  exportCommands,
  exportEvents,
  listEvents,
  listStreams,
  PageSchema,
  ReportQuerySchema,
  reportWork,
  SubmittedSchema,
  SummaryQuerySchema,
  showStream,
  submitWork,
  summarizeWork,
  WorkRequestSchema,
} from "./handlers.ts";
import type { Route } from "./route.ts";
import { AuthorizeSchema, authorizeStream, CancelSchema, cancelStream, resumeStream } from "./steering.ts";
import { StreamViewSchema } from "./views.ts";

/** An event as it is recorded: its envelope, which says who caused it and when, and what happened. */
const EventSchema: z.ZodType<StoredEvent> = z.object({ meta: EventMetaSchema, body: StreamEventSchema });

const placed = { position: z.number().int().positive() };

/** One line of the trail of events: an event, and its place in the order of the store. */
const EventLineSchema = z.object({ ...placed, meta: EventMetaSchema, body: StreamEventSchema });

/** One line of the trail of commands: who asked what of which stream, and what came of it. */
const CommandLineSchema = z.object({
  ...placed,
  meta: CommandMetaSchema,
  stream: StreamIdSchema,
  type: z.string(),
  disposition: z.enum(["accepted", "rejected", "refused"]),
});

/** Every operation of the API. */
export const ROUTES: readonly Route[] = [
  {
    method: "POST",
    path: "/projects/{project}/requests",
    id: "submitWork",
    summary:
      "Asks for work in a project. With an Idempotency-Key header, the same request sent twice is taken once.",
    needs: "request",
    body: WorkRequestSchema,
    status: ACCEPTED,
    answers: SubmittedSchema,
    handle: submitWork,
  },
  {
    method: "GET",
    path: "/projects/{project}/streams",
    id: "listStreams",
    summary: "Lists the streams of a project, in the order they were created.",
    needs: "read",
    status: OK,
    answers: z.object({ streams: z.array(StreamViewSchema) }),
    handle: listStreams,
  },
  {
    method: "GET",
    path: "/projects/{project}/streams/{stream}",
    id: "showStream",
    summary: "Says where a stream is, what it waits for, how it ended and what it consumed.",
    needs: "read",
    status: OK,
    answers: StreamViewSchema,
    handle: showStream,
  },
  {
    method: "GET",
    path: "/projects/{project}/streams/{stream}/events",
    id: "listEvents",
    summary: "Gives every event of a stream, in order: the whole history of its work.",
    needs: "read",
    status: OK,
    answers: z.object({ events: z.array(EventSchema) }),
    handle: listEvents,
  },
  {
    method: "POST",
    path: "/projects/{project}/streams/{stream}/cancel",
    id: "cancelStream",
    summary:
      "Stops a stream where it is, and ends the work under way for it. A stream that is entering the trunk is not stopped.",
    needs: "request",
    body: CancelSchema,
    status: OK,
    answers: StreamViewSchema,
    handle: cancelStream,
  },
  {
    method: "POST",
    path: "/projects/{project}/streams/{stream}/resume",
    id: "resumeStream",
    summary:
      "Takes a parked stream up again from where it stopped. Not one that waits for an authorization, and not one with nothing left to spend.",
    needs: "request",
    status: OK,
    answers: StreamViewSchema,
    handle: resumeStream,
  },
  {
    method: "POST",
    path: "/projects/{project}/streams/{stream}/authorize",
    id: "authorizeStream",
    summary:
      "Lets into the trunk a change that boros does not take there by itself. When a commit is named, only if it is the one that waits.",
    needs: "authorize",
    body: AuthorizeSchema,
    status: OK,
    answers: StreamViewSchema,
    handle: authorizeStream,
  },
  {
    method: "GET",
    path: "/projects/{project}/report",
    id: "reportWork",
    summary:
      "Says how the work of a project went: what reached the trunk, in how many sessions and at what cost, and how the reviews ended.",
    needs: "read",
    query: ReportQuerySchema,
    status: OK,
    answers: WorkReportSchema,
    handle: reportWork,
  },
  {
    method: "GET",
    path: "/projects/{project}/summary",
    id: "summarizeWork",
    summary:
      "Lists what boros did over the last days: what reached the trunk, what stopped and why, what waits to be let in, what the planners took for granted, the checks that changed their mind, and what it consumed.",
    needs: "read",
    query: SummaryQuerySchema,
    status: OK,
    answers: WorkSummarySchema,
    handle: summarizeWork,
  },
  {
    method: "GET",
    path: "/audit/events",
    id: "exportEvents",
    summary:
      "Exports everything that happened in the organization, one event per line, in the order it was recorded.",
    needs: "audit",
    query: PageSchema,
    status: OK,
    answers: EventLineSchema,
    inLines: true,
    handle: exportEvents,
  },
  {
    method: "GET",
    path: "/audit/commands",
    id: "exportCommands",
    summary:
      "Exports everything the organization asked of boros, one command per line, with who asked and what came of it.",
    needs: "audit",
    query: PageSchema,
    status: OK,
    answers: CommandLineSchema,
    inLines: true,
    handle: exportCommands,
  },
];
