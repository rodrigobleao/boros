import {
  CommandIdSchema,
  EffectIdSchema,
  FIRST_ATTEMPT,
  FIRST_STEP,
  type Instant,
  isOver,
  MAX_EVIDENCE_LINES,
  MS_PER_DAY,
  proposeRoutingOf,
  type Route,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { clip, isolationFor, limitsOf, refusalOf } from "./ask-runtime.ts";
import { readDisk } from "./disk.ts";
import { evidenceOf } from "./evidence.ts";
import { readFactKey } from "./evidence-fact.ts";
import { recordRequest, streamsOf } from "./front.ts";
import { ownOpening, restingOn, stateOf } from "./history.ts";
import type { Improve } from "./improve.ts";
import { intentOf } from "./inbox.ts";
import { logOf } from "./log.ts";
import type { Look } from "./look.ts";
import type { Application, StoredEvent, WorkTransaction } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import {
  PROPOSALS_JSON_SCHEMA,
  type ProposalsAnswer,
  ProposalsAnswerSchema,
  proposeBriefOf,
} from "./proposal.ts";
import { type Asking, askingAfterUnansweredRun } from "./propose-route.ts";
import type { EffectRef, RunReport, RunRequest } from "./run-contract.ts";
import { PROPOSING } from "./work.ts";

/**
 * The use case in which boros asks work of a project by itself. A program reads what was measured
 * in the work of the project, a model proposes requests from it, and a program decides what
 * becomes of each: models propose text, and code opens the streams, or does not.
 */

/** What one look at a project came to. */
export type Proposed = {
  /** The streams that boros opened for itself this time. */
  readonly opened: readonly StreamId[];
  /** What went wrong or was dropped, in words, one entry for each thing. It stopped nothing. */
  readonly problems: readonly string[];
};

const NOTHING: Proposed = { opened: [], problems: [] };

/** What starts the name of every stream that boros opens for itself, so that a person sees it in any list. */
const OWN_PREFIX = "improve-";

/** A name is a few words. With what starts it, it stays well inside the length of the name of a stream. */
const MAX_NAME_CHARS = 40;

/** A quote shorter than this is found in almost any fact, and says nothing of which one was meant. */
const MIN_QUOTE_CHARS = 12;

/**
 * How many runs a round may take: a second one when the first ended without an answer, as when
 * its runtime could not take the work, and never a third.
 */
const MAX_ROUND_RUNS = 2;

/** How many runs more a round may take once it goes to the route that the proposer names to use while its own is held. */
// why: that run says whether the other route is held too, and takes the place of none; held by "takes one run more than a proposer of one route, and never another"
const RUNS_ON_OTHER_ROUTE = 1;

const NO_ANSWER = "The proposer ended without the proposals that were asked.";

/** A stream that boros opened for itself: its events, and the first of them. */
type Own = { readonly opened: StoredEvent; readonly history: readonly StoredEvent[] };
type Proposer = Pick<
  Application,
  "store" | "clock" | "ids" | "policy" | "runtime" | "skills" | "isolation" | "disk"
>;

/**
 * How many requests boros may still make for itself now: what is left of the requests of a day,
 * counted over the last 24 hours from the streams it opened, or of the streams of its own that may
 * have work ahead at once, whichever is less. A stream of its own that is in the trunk or parked
 * has no work ahead, whatever it was parked for.
 */
function roomFor(bounds: Improve, own: readonly Own[], now: Instant): number {
  const lately = own.filter(({ opened }) => opened.meta.occurredAt > now - MS_PER_DAY);
  const open = own.filter(({ history }) => !isOver(stateOf(history)));
  return Math.min(bounds.perDay - lately.length, bounds.open - open.length);
}

/**
 * The name of a run of a round. A round is one look at a project: there is one for each day and
 * each number of streams that boros opened for itself so far, so a look that opened nothing is not
 * taken again that day, and one that opened something makes room for the next.
 */
function runOf(project: ProjectConfig, round: string, attempt: number): EffectRef {
  return {
    stream: StreamIdSchema.parse(project.id),
    id: EffectIdSchema.parse(`${PROPOSING}${round}-${attempt}`),
  };
}

/** A run of a round, and the report it came to. */
type Ran = { readonly run: EffectRef; readonly report: RunReport };

/**
 * Records a run of a look with what it consumed and the streams it opened. A run that was recorded
 * already, as one found again, stays as it was recorded.
 */
function recordLook(
  app: Proposer,
  tx: WorkTransaction,
  project: ProjectConfig,
  { run, report }: Ran,
  opened: readonly StreamId[],
) {
  const look: Look = {
    run: run.id,
    organization: project.organization,
    project: project.id,
    recordedAt: app.clock.now(),
    usage: report.usage,
    ending: report.ending.kind,
    opened,
  };
  return tx.recordLook(look);
}

/** Records a run of a look that opened nothing, in a transaction of its own. */
function lookedAt(app: Proposer, project: ProjectConfig, ran: Ran): Promise<void> {
  return app.store.transaction((tx) => recordLook(app, tx, project, ran, []));
}

/**
 * The report of the run of a round: the one that already happened, found again, or a new one. A
 * run that ended without an answer is followed by one more, and not before the route it is asked
 * of takes work again. A run that finds its route held is followed at once by one on the route that
 * the proposer names to use meanwhile, when it names one, and the round may then take one run more:
 * it has as many left as without it. When both are held, the round waits for the first of the two. The
 * run that is passed over is recorded then: it consumed what it consumed, and nothing records it later.
 */
async function reportOf(
  app: Proposer,
  project: ProjectConfig,
  round: string,
  request: (run: EffectRef, attempt: number, route: Route) => RunRequest,
): Promise<Ran> {
  const { own, whileHeld } = proposeRoutingOf(app.policy);
  let asking: Asking = { route: own, holds: [] };
  let most = MAX_ROUND_RUNS;
  for (let attempt = FIRST_ATTEMPT; ; attempt += 1) {
    const run = runOf(project, round, attempt);
    const earlier = await app.runtime.resume(run);
    const report = earlier ?? (await app.runtime.start(request(run, attempt, asking.route)));
    const ran = { run, report };
    if (report.ending.kind === "answered") return ran;
    const next = askingAfterUnansweredRun(asking, report.ending, whileHeld);
    const toOther = next.moved?.standsInFor !== undefined;
    if (toOther) most = MAX_ROUND_RUNS + RUNS_ON_OTHER_ROUTE;
    const isHeld = next.until !== undefined && next.until > app.clock.now();
    const later = isHeld || (earlier === undefined && !toOther);
    if (attempt === most || later) return ran;
    await lookedAt(app, project, ran);
    asking = next.asking;
  }
}

type Candidate = { readonly stream: StreamId; readonly intent: string; readonly evidence: string[] };

function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

/** The name of a proposal as the name of a stream allows it: lower case, digits, and single dashes between. */
function nameOf(name: string): string {
  const words = name.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return words.join("-").slice(0, MAX_NAME_CHARS);
}

/**
 * The proposals that may become streams, and why each of the others may not. A proposal rests on
 * the facts that its quotes are found in. One that quotes none of them is an opinion, and one
 * whose facts all found a stream of boros's own before is the same request made again: neither
 * becomes a stream.
 */
function fitted(
  proposals: ProposalsAnswer["proposals"],
  facts: readonly string[],
  used: ReadonlySet<string>,
): { fit: Candidate[]; problems: string[] } {
  const fit: Candidate[] = [];
  const problems: string[] = [];
  for (const proposal of proposals) {
    const name = nameOf(proposal.name);
    const quotes = proposal.evidence.map(oneLine).filter((quote) => quote.length >= MIN_QUOTE_CHARS);
    const evidence = facts.filter((fact) => quotes.some((quote) => fact.includes(quote)));
    const said = name === "" ? JSON.stringify(proposal.name) : `${OWN_PREFIX}${name}`;
    if (name === "") problems.push(`The proposal ${said} was dropped: its name names nothing.`);
    else if (evidence.length === 0) {
      problems.push(`The proposal ${said} was dropped: it quotes no fact of what boros measured.`);
    } else if (evidence.every((fact) => used.has(readFactKey(fact)))) {
      problems.push(
        `The proposal ${said} was dropped: boros already asked for work that rests on the same facts.`,
      );
    } else {
      const stream = StreamIdSchema.parse(said);
      const intent = intentOf({ title: proposal.intent, body: "" });
      fit.push({ stream, intent, evidence: evidence.slice(0, MAX_EVIDENCE_LINES) });
    }
  }
  return { fit, problems };
}

function factKeysOfOwnStreams(own: readonly Own[]): Set<string> {
  return new Set(own.flatMap(({ opened }) => restingOn(opened).map(readFactKey)));
}

/**
 * Opens the stream of each proposal, all in one transaction, as requests of the system, and records
 * the run of the look with them: the ones of a round are all opened or none is, so a round is never
 * taken half, and the look names the streams that it opened. A name that a stream has is not opened
 * again, whoever opened it. A run that is recorded already opens nothing more: it opened what its
 * look says.
 */
function open(
  app: Proposer,
  project: ProjectConfig,
  ran: Ran,
  candidates: readonly Candidate[],
  problems: string[],
): Promise<StreamId[]> {
  const asker = { project, actor: { kind: "system" } } as const;
  const origin = { organization: project.organization, project: project.id };
  return app.store.transaction(async (tx) => {
    const opened: StreamId[] = [];
    const looks = await tx.looksOf(origin);
    const taken = candidates.length > 0 && looks.some((look) => look.run === ran.run.id);
    for (const candidate of taken ? [] : candidates) {
      // A stream of that name whose log cannot be read has the name too, and stops no other proposal.
      if ((await logOf(tx, candidate.stream)).state.status !== "absent") {
        problems.push(`The proposal ${candidate.stream} was not opened: a stream has that name already.`);
        continue;
      }
      await recordRequest(app, tx, asker, CommandIdSchema.parse(app.ids.next()), candidate);
      opened.push(candidate.stream);
    }
    if (taken) problems.push(`No proposal was opened: the answer of ${ran.run.id} was taken already.`);
    await recordLook(app, tx, project, ran, opened);
    return opened;
  });
}

/** The request of the run of a round. The proposer reads the repository of the project itself, and may write nowhere. */
function requestOf(
  app: Proposer,
  project: ProjectConfig,
  told: { readonly evidence: string; readonly most: number },
  run: EffectRef,
  attempt: number,
  route: Route,
): RunRequest {
  const { evidence, most } = told;
  const opening = proposeBriefOf({ evidence, trunk: project.trunk, most, guidance: app.skills.propose });
  return {
    run,
    purpose: "propose",
    workspace: { stream: run.stream, path: project.repository },
    step: FIRST_STEP,
    attempt,
    route,
    instructions: evidence,
    brief: { opening },
    limits: limitsOf(app),
    isolation: isolationFor(app, project),
    environment: project.environment,
    access: "read",
    answer: PROPOSALS_JSON_SCHEMA,
  };
}

/**
 * Looks at the work of a project and asks, for boros itself, for what a proposer finds worth
 * asking: nothing for a project that does not say `improve`, nothing past its counts, nothing
 * when nothing was measured that went wrong, and nothing while the disk of the data folder is
 * short. Whatever it opens is a request like any other, and goes through the same gates, the
 * review and the authorization.
 */
export async function propose(app: Proposer, project: ProjectConfig): Promise<Proposed> {
  const bounds = project.improve;
  if (bounds === undefined) return NOTHING;
  const now = app.clock.now();
  const histories = (await streamsOf(app, project)).map((reading) => reading.history);
  const own = histories.flatMap((history) => {
    const opened = ownOpening(history);
    return opened ? [{ opened, history }] : [];
  });
  const room = roomFor(bounds, own, now);
  if (room <= 0) return NOTHING;
  const evidence = evidenceOf(project.id, histories, now);
  if (evidence.signals === 0) return NOTHING;
  // A proposal is a run too, and none starts while the disk is short: the next look finds the same work.
  if ((await readDisk(app)).kind === "short") return NOTHING;
  const round = `${Math.floor(now / MS_PER_DAY)}-${own.length}`;
  const told = { evidence: evidence.text, most: room };
  const ran = await reportOf(app, project, round, (run, attempt, route) =>
    requestOf(app, project, told, run, attempt, route),
  );
  const { ending } = ran.report;
  if (ending.kind !== "answered") {
    await lookedAt(app, project, ran);
    return { opened: [], problems: [`No proposal was made. ${clip(ending.why)}`] };
  }
  const read = ProposalsAnswerSchema.safeParse(ending.answer);
  if (!read.success) {
    await lookedAt(app, project, ran);
    return { opened: [], problems: [refusalOf(NO_ANSWER, read.error)] };
  }
  const { fit, problems } = fitted(read.data.proposals, evidence.facts, factKeysOfOwnStreams(own));
  const opened = await open(app, project, ran, fit.slice(0, room), problems);
  return { opened, problems };
}
