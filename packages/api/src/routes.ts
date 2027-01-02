import {
  IssuesFoundSchema,
  OpenIssuesInOrderSchema,
  ServiceSchema,
  type StoredEvent,
  WorkReportSchema,
  WorkRequestSchema,
  WorkSummarySchema,
} from "@boros/application";
import { EventMetaSchema, StreamEventSchema } from "@boros/kernel";
import { z } from "zod";
import { CheckupSchema, checkInstallation } from "./checkup.ts";
import { ACCEPTED, OK } from "./constants.ts";
import { FeedQuerySchema, followProject } from "./feed.ts";
import {
  BoardSchema,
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
import {
  describeService,
  listIssuesFound,
  listIssuesInOrder,
  listProjects,
  ProjectsSchema,
  QuotaSchema,
  readQuota,
} from "./reads.ts";
import type { Route } from "./route.ts";
import { AuthorizeSchema, authorizeStream, CancelSchema, cancelStream, resumeStream } from "./steering.ts";
import { StreamViewSchema } from "./views.ts";

/** An event as it is recorded: its envelope, which says who caused it and when, and what happened. */
export const EventSchema: z.ZodType<StoredEvent> = z.object({
  meta: EventMetaSchema,
  body: StreamEventSchema,
});

/** Every operation of the API. */
export const ROUTES: readonly Route[] = [
  {
    method: "GET",
    path: "/service",
    id: "describeService",
    summary:
      "Says what this boros is: the version of its code, since when it serves, how many streams are under way and how many reached the trunk in the last day, the bounds of its policy, and the troubles that are open.",
    status: OK,
    answers: ServiceSchema,
    handle: describeService,
  },
  {
    method: "GET",
    path: "/quota",
    id: "readQuota",
    summary:
      "Says how much of the plan of each runtime is used, without spending any of it. A runtime with no quota that boros can read says so.",
    status: OK,
    answers: QuotaSchema,
    handle: readQuota,
  },
  {
    method: "GET",
    path: "/projects",
    id: "listProjects",
    summary:
      "Lists the projects that this boros works on, each with what a screen draws with and nothing of the machine.",
    status: OK,
    answers: ProjectsSchema,
    handle: listProjects,
  },
  {
    method: "POST",
    path: "/projects/{project}/requests",
    id: "submitWork",
    summary:
      "Asks for work in a project. With `autonomy`, the request says up to which tier its change enters the trunk by itself, and the policy says it when left out. With `after`, the stream does not start before the streams it names are in the trunk, and is parked when one of them ends anywhere else, until each of them is on its way again or in the trunk; a name that is no other stream of the project is not found, and nothing is recorded. With `replaces`, the request names one stream of the project that was cancelled or told to stop, and every stream that waits on that one waits on the new one from then on; any other name is refused, and so is a request that comes after the stream it replaces or after one that waits on it, and nothing is recorded. With an Idempotency-Key header, the same request sent twice is taken once.",
    body: WorkRequestSchema,
    status: ACCEPTED,
    answers: SubmittedSchema,
    records: true,
    handle: submitWork,
  },
  {
    method: "GET",
    path: "/projects/{project}/streams",
    id: "listStreams",
    summary:
      "Lists the streams of a project, in the order they were created, each with what a card shows, and the cursor to follow them from on the feed.",
    status: OK,
    answers: BoardSchema,
    handle: listStreams,
  },
  {
    method: "GET",
    path: "/projects/{project}/feed",
    id: "followProject",
    summary:
      "Follows the work of a project on a line that stays open: every event of the project, in the order it was recorded, as one message of text/event-stream whose id is the cursor to come back with. A line that starts with a colon carries nothing and says the line is alive.",
    query: FeedQuerySchema,
    status: OK,
    answers: EventSchema,
    feed: true,
    handle: followProject,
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
    records: true,
    handle: cancelStream,
  },
  {
    method: "POST",
    path: "/projects/{project}/streams/{stream}/resume",
    id: "resumeStream",
    summary:
      "Takes a parked stream up again from where it stopped, whatever it spent. Not one whose change is above what its request lets into the trunk, which authorize lets in.",
    status: OK,
    answers: StreamViewSchema,
    records: true,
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
    records: true,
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
      "Lists first what waits for the owner of a project now, whatever the days, and then what boros did over the last days: what reached the trunk, the checks that refuse the trunk by itself now and the streams that wait for it, what stopped and why, what ended above what its request lets into the trunk, what the planners took for granted, the checks that changed their mind, which boros runs, its starts and the updates of it that were refused, the signals of what a person should look at, what the daily readings found behind them, and what it consumed.",
    query: SummaryQuerySchema,
    status: OK,
    answers: WorkSummarySchema,
    handle: summarizeWork,
  },
  {
    method: "GET",
    path: "/projects/{project}/issues",
    id: "listIssuesFound",
    summary:
      "Says what the readings of the open issues of a project found of each: done, partly done, the same as another, out of date, too large, waiting for a decision of the owner, worth doing or not known, with what shows it, whether the answer still stands, how many issues wait to be read and what the readings of the last days consumed. It asks the forge which issues are open, for a project whose file has them read. It starts no reading and changes no issue.",
    status: OK,
    answers: IssuesFoundSchema,
    handle: listIssuesFound,
  },
  {
    method: "GET",
    path: "/projects/{project}/issues/order",
    id: "listIssuesInOrder",
    summary:
      "Puts the open issues of a project that carry its label in one order, the one to take first at the top, each with its points and what gave them. The ones that may not be taken now are listed apart, each with its reasons, and the numbers of the policy that were used come at the end. The order is made anew each time, for a project whose file has its open issues read, and `state` says so when there is none. It only reads from the forge, and it starts no work and no reading.",
    status: OK,
    answers: OpenIssuesInOrderSchema,
    handle: listIssuesInOrder,
  },
  {
    method: "GET",
    path: "/checkup",
    id: "checkInstallation",
    summary:
      "Looks at the machine and at every project, and says of each part whether boros has what it needs there and what to do about what is wrong. It changes nothing and spends nothing.",
    status: OK,
    answers: CheckupSchema,
    handle: checkInstallation,
  },
];
