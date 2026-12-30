import {
  type ActorId,
  type CommandId,
  MAX_INTENT_CHARS,
  type Place,
  PlaceSchema,
  type StreamId,
  type Tier,
} from "@boros/kernel";
import { autonomyNamed } from "../log/history.ts";
import { logOf } from "../log/log.ts";
import { saidBy } from "../log/troubles.ts";
import type { Application, WorkTransaction } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { joinTitleTextAndComments } from "../shared/comments-in-intent.ts";
import { type Asker, recordRequest } from "./front.ts";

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
  readonly number: number;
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
  tellTooLong(project: ProjectConfig, request: WaitingRequest, chars: number): Promise<void>;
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
  readonly opened?: boolean;
  readonly autonomy?: Tier | undefined;
};

type Taker = Pick<Application, "store" | "clock" | "ids" | "policy" | "inbox" | "openIssues">;

async function readStanding(
  tx: WorkTransaction,
  project: ProjectConfig,
  request: WaitingRequest,
): Promise<Standing | undefined> {
  const { history } = await logOf(tx, request.stream);
  const first = history[0]?.meta;
  if (first === undefined) return undefined;
  const isItsStream =
    first.causedBy === request.command &&
    first.organization === project.organization &&
    first.project === project.id;
  return { isItsStream, autonomy: autonomyNamed(history) };
}

async function openStreamOfWaitingRequest(
  app: Pick<Application, "clock" | "ids" | "policy">,
  tx: WorkTransaction,
  project: ProjectConfig,
  request: WaitingRequest,
  intent: string,
): Promise<Standing | undefined> {
  const { stream, autonomy } = request;
  const asker: Asker = { project, actor: { kind: "person", id: request.by } };
  const asked = { intent, stream, autonomy, askedIn: askedInOf(request) };
  const result = await recordRequest(app, tx, asker, request.command, asked);
  const standing = await readStanding(tx, project, request);
  return standing && { ...standing, opened: result.kind === "accepted" };
}

async function tellWhereAsked(request: WaitingRequest, happened: string, tell: () => Promise<void>) {
  try {
    await tell();
    return [];
  } catch (failure) {
    return [
      `The request ${request.stream} was ${happened}, and that could not be said where it was asked. ${saidBy(failure)}`,
    ];
  }
}

async function leaveRequestTooLong(
  app: Taker,
  project: ProjectConfig,
  request: WaitingRequest,
  chars: number,
): Promise<Intake> {
  const why = `The request ${request.stream} was not taken: with its title and its comments it has ${chars} characters, and boros takes ${MAX_INTENT_CHARS} at most and cuts none.`;
  const untold = await tellWhereAsked(request, "not taken", () =>
    app.inbox.tellTooLong(project, request, chars),
  );
  return { opened: [], problems: [why, ...untold] };
}

async function takeRequest(app: Taker, project: ProjectConfig, request: WaitingRequest): Promise<Intake> {
  const { stream, number } = request;
  let standing = await app.store.transaction((tx) => readStanding(tx, project, request));
  if (standing === undefined) {
    let intent: string;
    try {
      const comments = await app.openIssues.listCommentsOfIssue(project, number);
      intent = joinTitleTextAndComments({ ...request, comments });
    } catch (failure) {
      const why = `The request ${stream} was not taken yet: its comments could not be read. ${saidBy(failure)}`;
      return { opened: [], problems: [why] };
    }
    if (intent.length > MAX_INTENT_CHARS) return leaveRequestTooLong(app, project, request, intent.length);
    standing = await app.store.transaction((tx) =>
      openStreamOfWaitingRequest(app, tx, project, request, intent),
    );
  }
  // why: a stream of that name whose log cannot be read keeps the name, and stops no other request; held by "is not taken when nothing can be read of a log of its name, and the others are"
  if (!standing?.isItsStream) {
    const why = `The request ${stream} was not taken: a stream of that name holds other work.`;
    return { opened: [], problems: [why] };
  }
  const problems = await tellWhereAsked(request, "taken", () =>
    // why: the label may say another tier by now, and the stream holds the one it was opened with; held by "is told what its stream holds and not what the place says later: a tier named after it was taken changes nothing"
    app.inbox.acknowledge(project, { ...request, autonomy: standing.autonomy }),
  );
  return { opened: standing.opened ? [stream] : [], problems };
}

export async function takeIn(app: Taker, project: ProjectConfig): Promise<Intake> {
  let waiting: WaitingRequest[];
  try {
    waiting = await app.inbox.waiting(project);
  } catch (failure) {
    return {
      opened: [],
      problems: [`What is asked of the project could not be read. ${saidBy(failure)}`],
    };
  }
  const intakes: Intake[] = [];
  for (const request of waiting) intakes.push(await takeRequest(app, project, request));
  return {
    opened: intakes.flatMap(({ opened }) => opened),
    problems: intakes.flatMap(({ problems }) => problems),
  };
}
