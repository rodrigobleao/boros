import {
  type ActorId,
  type CommandId,
  IntentSchema,
  type Place,
  PlaceSchema,
  type StreamId,
  type Tier,
} from "@boros/kernel";
import { clipTo } from "./ask-runtime.ts";
import { type Asker, recordRequest } from "./front.ts";
import { autonomyNamed } from "./history.ts";
import { logOf } from "./log.ts";
import type { Application, WorkTransaction } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import { saidBy } from "./troubles.ts";

/**
 * A request for work as it waits in a place outside boros, such as an issue of a repository. It is
 * what was written there at the moment it was read.
 */
export type WaitingRequest = {
  /**
   * The stream that the request becomes, and the command that opens that stream. Both are the same
   * every time the request is read, and no other request of that place ever gets them: that is what
   * makes a request that is read twice one stream.
   */
  readonly stream: StreamId;
  readonly command: CommandId;
  /** Who asked, as the place names them. */
  readonly by: ActorId;
  /** What was asked: a title, which is never blank, and the rest, which may be empty. */
  readonly title: string;
  readonly body: string;
  /**
   * Up to which tier the change of the request enters the trunk by itself, when the place says so
   * in its own way, as a label of an issue does. Left out, the policy says it.
   */
  readonly autonomy?: Tier | undefined;
  /**
   * Where the request is seen in that place, when it has a page there: the address as the place
   * gave it, and its number there when it has one. The stream says it from its first event on.
   */
  readonly askedIn?: Place | undefined;
};

/**
 * A place outside boros where work is asked of a project. boros only reads there what waits and
 * says there that it took a request: everything it knows of the work stays in its own log. How a
 * stream ended is told there as it is told anywhere, through `Notifier`.
 */
export interface Inbox {
  /**
   * The requests that wait for the project, the oldest first: the ones that whoever may ask for
   * work asked for there. One stays in the list after it was taken, for as long as it is open in
   * that place. Nothing for a project that names no such place.
   */
  waiting(project: ProjectConfig): Promise<WaitingRequest[]>;
  /**
   * Says, where the request was asked, that boros took it, as which stream, and up to which tier
   * its change enters the trunk by itself when the request named one. It may be asked any number of
   * times, as after a crash, and is written there once.
   */
  acknowledge(project: ProjectConfig, request: WaitingRequest): Promise<void>;
}

/** What one reading of the inbox of a project came to. */
export type Intake = {
  /** The streams that this reading opened, in the order their requests were asked. */
  readonly opened: readonly StreamId[];
  /**
   * What went wrong, in words, one entry for each thing. A problem with one request leaves the
   * others as they were: everything else was still done.
   */
  readonly problems: readonly string[];
};

/** What stands between the title of a request and the rest of it: a blank line. */
const AFTER_TITLE = "\n\n";

/** How a line ends in what a page of the web sends: a return and a new line. An intent keeps the second. */
const RETURN_AND_NEW_LINE = "\r\n";

// unobservable: types: the kernel always says how long an intent may be, so no test finds this value missing
const MAX_INTENT_CHARS = IntentSchema.maxLength ?? Number.POSITIVE_INFINITY;

/**
 * The intent of a request: its title, a blank line and the rest, as far as an intent goes. What
 * does not fit is cut, with a mark where it was cut.
 */
export function intentOf(request: Pick<WaitingRequest, "title" | "body">): string {
  const body = request.body.replaceAll(RETURN_AND_NEW_LINE, "\n").trim();
  const title = request.title.trim();
  const whole = body === "" ? title : `${title}${AFTER_TITLE}${body}`;
  return IntentSchema.parse(clipTo(whole, MAX_INTENT_CHARS));
}

/**
 * Where a request was asked, as its stream will say it. The place is not taken on trust: what it
 * gave that is no address of the web is left out, and the request is taken all the same.
 */
function askedInOf(request: WaitingRequest): Place | undefined {
  return PlaceSchema.safeParse(request.askedIn).data;
}

/**
 * What became of a request: whether its stream is the one it opened, whether it opened it just now,
 * and what that stream lets into the trunk by itself, as its log says and not as the place says now.
 */
type Standing = {
  readonly isItsStream: boolean;
  readonly opened: boolean;
  readonly autonomy?: Tier | undefined;
};

/**
 * Opens the stream of a request, unless the request was taken already. Whether it was is read from
 * the log and from nowhere else: the stream is the one of this request when its first event was
 * caused by the command of the request, in this project. A stream that only has the name holds
 * other work.
 */
async function open(
  app: Pick<Application, "clock" | "ids" | "policy">,
  tx: WorkTransaction,
  project: ProjectConfig,
  request: WaitingRequest,
): Promise<Standing> {
  const asker: Asker = { project, actor: { kind: "person", id: request.by } };
  const asked = { intent: intentOf(request), stream: request.stream, autonomy: request.autonomy };
  const placed = { ...asked, askedIn: askedInOf(request) };
  const result = await recordRequest(app, tx, asker, request.command, placed);
  // A stream of that name whose log cannot be read keeps the name, and the other requests are still taken.
  const { history } = await logOf(tx, request.stream);
  const first = history[0]?.meta;
  const isItsStream =
    first?.causedBy === request.command &&
    first.organization === project.organization &&
    first.project === project.id;
  return { isItsStream, opened: result.kind === "accepted", autonomy: autonomyNamed(history) };
}

/**
 * Takes in what waits in the inbox of a project: each request becomes a stream, once, and is told
 * so where it was asked. A request that was taken before is not taken again, and is told again
 * only if the process died before it could say so the first time.
 *
 * A failure of the inbox stops nothing. It is answered as a problem, and the next reading tries
 * again: the stream of a request is opened before anything is written outside, so nothing that was
 * written there is ever untrue.
 */
export async function takeIn(
  app: Pick<Application, "store" | "clock" | "ids" | "policy" | "inbox">,
  project: ProjectConfig,
): Promise<Intake> {
  const opened: StreamId[] = [];
  const problems: string[] = [];
  let waiting: WaitingRequest[] = [];
  try {
    waiting = await app.inbox.waiting(project);
  } catch (failure) {
    problems.push(`What is asked of the project could not be read. ${saidBy(failure)}`);
  }
  for (const request of waiting) {
    const standing = await app.store.transaction((tx) => open(app, tx, project, request));
    if (!standing.isItsStream) {
      problems.push(`The request ${request.stream} was not taken: a stream of that name holds other work.`);
      continue;
    }
    if (standing.opened) opened.push(request.stream);
    try {
      // What is said there is what the stream holds: a request that was read again may say otherwise by now.
      await app.inbox.acknowledge(project, { ...request, autonomy: standing.autonomy });
    } catch (failure) {
      problems.push(
        `The request ${request.stream} was taken, and that could not be said where it was asked. ${saidBy(failure)}`,
      );
    }
  }
  return { opened, problems };
}
