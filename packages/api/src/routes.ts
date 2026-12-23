import { type StoredEvent, WorkReportSchema, WorkRequestSchema, WorkSummarySchema } from "@boros/application";
import { EventMetaSchema, StreamEventSchema } from "@boros/kernel";
import { z } from "zod";
import { ACCEPTED, OK } from "./constants.ts";
import {
  listEvents,
  listStreams,
  ReportQuerySchema,
  reportWork,
  SubmittedSchema,
  SummaryQuerySchema,
  showStream,
  submitWork,
  summarizeWork,
} from "./handlers.ts";
import type { Route } from "./route.ts";
import { AuthorizeSchema, authorizeStream, CancelSchema, cancelStream, resumeStream } from "./steering.ts";
import { StreamViewSchema } from "./views.ts";

/** An event as it is recorded: its envelope, which says who caused it and when, and what happened. */
const EventSchema: z.ZodType<StoredEvent> = z.object({ meta: EventMetaSchema, body: StreamEventSchema });

/** Every operation of the API. */
export const ROUTES: readonly Route[] = [
  {
    method: "POST",
    path: "/projects/{project}/requests",
    id: "submitWork",
    summary:
      "Asks for work in a project. With `autonomy`, the request says up to which tier its change enters the trunk by itself, and the policy says it when left out. With an Idempotency-Key header, the same request sent twice is taken once.",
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
    status: OK,
    answers: z.object({ streams: z.array(StreamViewSchema) }),
    handle: listStreams,
  },
  {
    method: "GET",
    path: "/projects/{project}/streams/{stream}",
    id: "showStream",
    summary: "Says where a stream is, what it waits for, how it ended and what it consumed.",
    status: OK,
    answers: StreamViewSchema,
    handle: showStream,
  },
  {
    method: "GET",
    path: "/projects/{project}/streams/{stream}/events",
    id: "listEvents",
    summary: "Gives every event of a stream, in order: the whole history of its work.",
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
      "Takes a parked stream up again from where it stopped. Not one whose change is above what its request lets into the trunk, which authorize lets in, and not one with nothing left to spend.",
    status: OK,
    answers: StreamViewSchema,
    handle: resumeStream,
  },
  {
    method: "POST",
    path: "/projects/{project}/streams/{stream}/authorize",
    id: "authorizeStream",
    summary:
      "Lets into the trunk, afterwards, a change that ended above what its request lets in. When a commit is named, only if it is the one that the stream keeps. boros never waits for this.",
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
      "Lists what boros did over the last days: what reached the trunk, what stopped and why, what ended above what its request lets into the trunk, what the planners took for granted, the checks that changed their mind, and what it consumed.",
    query: SummaryQuerySchema,
    status: OK,
    answers: WorkSummarySchema,
    handle: summarizeWork,
  },
];
