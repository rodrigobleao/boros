import {
  CommandIdSchema,
  type Instant,
  isOver,
  MAX_EVIDENCE_LINES,
  MAX_OWN_REQUEST_CHARS,
  MS_PER_DAY,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { clip, refusalOf } from "../agent/ask-runtime.ts";
import { readDisk } from "../installation/disk.ts";
import { ownOpening, restingOn, stateOf } from "../log/history.ts";
import { logOf } from "../log/log.ts";
import type { Application, StoredEvent } from "../ports.ts";
import type { Improve } from "../project/improve.ts";
import type { ProjectConfig } from "../project/project.ts";
import {
  askInRounds,
  type RunOfRound,
  recordRunOfLook,
  recordRunThatOpenedNothing,
} from "../rounds/rounds-of-asking.ts";
import { recordRequest, streamsOf } from "../service/front.ts";
import { replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";
import { fitNameOfStream, MIN_QUOTE_CHARS, OWN_STREAM_PREFIX, oneLine } from "../shared/text.ts";
import { evidenceOf } from "./evidence.ts";
import { readFactKey } from "./evidence-fact.ts";
import {
  PROPOSALS_JSON_SCHEMA,
  type ProposalsAnswer,
  ProposalsAnswerSchema,
  proposeBriefOf,
} from "./proposal.ts";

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

const NO_ANSWER = "The proposer ended without the proposals that were asked.";

/** A stream that boros opened for itself: its events, and the first of them. */
type Own = { readonly opened: StoredEvent; readonly history: readonly StoredEvent[] };
type Proposer = Pick<
  Application,
  | "store"
  | "clock"
  | "ids"
  | "policy"
  | "runtime"
  | "skills"
  | "isolation"
  | "knownPlaces"
  | "disk"
  | "troubles"
>;

function leaveOutPartsOfDivided(own: readonly Own[]): readonly Own[] {
  return own.filter(({ history }) => stateOf(history).part === undefined);
}

function roomFor(bounds: Improve, own: readonly Own[], now: Instant): number {
  const lately = leaveOutPartsOfDivided(own).filter(
    ({ opened }) => opened.meta.occurredAt > now - MS_PER_DAY,
  );
  const open = own.filter(({ history }) => !isOver(stateOf(history)));
  return Math.min(bounds.perDay - lately.length, bounds.open - open.length);
}

type Candidate = { readonly stream: StreamId; readonly intent: string; readonly evidence: string[] };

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
    const name = fitNameOfStream(proposal.name);
    const quotes = proposal.evidence.map(oneLine).filter((quote) => quote.length >= MIN_QUOTE_CHARS);
    const intent = replaceLinesThatHoldKeys(proposal.intent);
    const evidence = facts.filter((fact) => quotes.some((quote) => fact.includes(quote)));
    const said = name === "" ? JSON.stringify(proposal.name) : `${OWN_STREAM_PREFIX}${name}`;
    if (name === "") problems.push(`The proposal ${said} was dropped: its name names nothing.`);
    else if (evidence.length === 0) {
      problems.push(`The proposal ${said} was dropped: it quotes no fact of what boros measured.`);
    } else if (evidence.every((fact) => used.has(readFactKey(fact)))) {
      problems.push(
        `The proposal ${said} was dropped: boros already asked for work that rests on the same facts.`,
      );
    } else if (intent.length > MAX_OWN_REQUEST_CHARS) {
      problems.push(
        `The proposal ${said} was dropped: its request has ${intent.length} characters, and the most is ${MAX_OWN_REQUEST_CHARS}.`,
      );
    } else {
      const stream = StreamIdSchema.parse(said);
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
  ran: RunOfRound,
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
    await recordRunOfLook(app, tx, project, ran, { opened });
    return opened;
  });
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
  const round = `${Math.floor(now / MS_PER_DAY)}-${leaveOutPartsOfDivided(own).length}`;
  const told = { evidence: evidence.text, trunk: project.trunk, most: room, guidance: app.skills.propose };
  const opening = proposeBriefOf(told);
  const question = { round, instructions: evidence.text, opening, answer: PROPOSALS_JSON_SCHEMA };
  const ran = await askInRounds(app, project, question);
  const { ending } = ran.report;
  if (ending.kind !== "answered") {
    await recordRunThatOpenedNothing(app, project, ran);
    return { opened: [], problems: [`No proposal was made. ${clip(ending.why)}`] };
  }
  const read = ProposalsAnswerSchema.safeParse(ending.answer);
  if (!read.success) {
    await recordRunThatOpenedNothing(app, project, ran);
    return { opened: [], problems: [refusalOf(NO_ANSWER, read.error)] };
  }
  const { fit, problems } = fitted(read.data.proposals, evidence.facts, factKeysOfOwnStreams(own));
  const opened = await open(app, project, ran, fit.slice(0, room), problems);
  return { opened, problems };
}
