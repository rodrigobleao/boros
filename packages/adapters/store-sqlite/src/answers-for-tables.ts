import { countWithNoun } from "@boros/application";
import { ActorSchema, type Effect, type StreamCommand } from "@boros/kernel";
import { z } from "zod";
import type { MoveToGiveUp } from "./copy-of-update.ts";
import { installationRecordIn, jsonIn } from "./rows.ts";

type AnswerForTable =
  | { readonly counts: false; readonly why: string }
  | {
      readonly counts: true;
      readonly comparedOn: readonly string[];
      readonly onlyRowsWhere?: string;
      readonly describe: (rows: readonly unknown[], move: MoveToGiveUp) => string[];
    };

const REQUEST = "the request of the stream";
const WORDS_OF_ORDERS_BY_OTHERS: Readonly<Partial<Record<StreamCommand["type"], string>>> = {
  OpenStream: REQUEST,
  PlanStream: REQUEST,
  CancelStream: "the order to cancel the stream",
  ResumeStream: "the order to resume the stream",
  AuthorizeStream: "the order to authorize the stream",
};
const WORDS_OF_ORDERS: ReadonlyMap<string, string> = new Map(Object.entries(WORDS_OF_ORDERS_BY_OTHERS));

const WORDS_OF_EACH_EFFECT: Readonly<Record<Effect["kind"], string>> = {
  PlanWork: "the planning",
  ExecuteRun: "a run of an agent",
  DiagnoseStep: "the diagnosis of a step",
  ReplanWork: "a new planning of what is left",
  AnalyzeSpending: "the analysis of what was spent",
  AnalyzeLadderEnd: "the analysis of a step that used up its tries",
  RunGates: "a round of gates",
  AwaitChecks: "a round of checks at the remote",
  SealStep: "the commit of a step",
  AssessChange: "a look at what changed",
  ReviewChange: "a review",
  Integrate: "the entry into the trunk",
  Announce: "the notice of how it ended",
  ReadTrunk: "a reading of the trunk",
};
const WORDS_OF_EFFECTS: ReadonlyMap<string, string> = new Map(Object.entries(WORDS_OF_EACH_EFFECT));

const RowOfStreamSchema = z.object({ stream: z.string() });
const RowOfCommandSchema = RowOfStreamSchema.extend({
  type: z.string(),
  actor: z.string(),
  disposition: z.string(),
});
const RowOfEffectSchema = RowOfStreamSchema.extend({ body: z.string() });
const RowOfProjectSchema = z.object({ organization: z.string(), project: z.string() });
const RowOfLookSchema = RowOfProjectSchema.extend({ run: z.string() });
const RowOfCheckSchema = RowOfProjectSchema.extend({ trunk: z.string(), gate: z.string() });
const RowOfOrderSchema = RowOfProjectSchema.extend({ lifted_at: z.number().nullable(), body: z.string() });
const RowOfInterviewSchema = RowOfProjectSchema.extend({
  kind: z.string(),
  name: z.string(),
  interview: z.string(),
});
const RowOfRecordSchema = z.object({ name: z.string().nullable(), body: z.string() });
const OrderNamedSchema = z.object({ kind: z.enum(["drain", "pause"]) });
const EffectNamedSchema = z.object({ kind: z.string() });

function countRowsOfEachStream(streams: readonly string[]): [stream: string, count: number][] {
  const counts = new Map<string, number>();
  for (const stream of streams) counts.set(stream, (counts.get(stream) ?? 0) + 1);
  return [...counts];
}

function nameProject({ organization, project }: z.infer<typeof RowOfProjectSchema>): string {
  return `the project "${organization}/${project}"`;
}

function isOrderOfBorosItself({ actor }: z.infer<typeof RowOfCommandSchema>): boolean {
  const read = ActorSchema.safeParse(jsonIn(actor));
  return read.success && read.data.kind === "system";
}

function describeCommands(rows: readonly unknown[]): string[] {
  const commands = rows.map((row) => RowOfCommandSchema.parse(row));
  const ofBoros = commands.filter(isOrderOfBorosItself);
  const ofOthers = commands.filter((command) => !isOrderOfBorosItself(command));
  const asked = ofOthers.map(({ stream, type, disposition }) => {
    const words = WORDS_OF_ORDERS.get(type) ?? `the order ${type} to the stream`;
    return `${words} "${stream}"${disposition === "accepted" ? "" : ", which was not taken"}`;
  });
  const byItself = countRowsOfEachStream(ofBoros.map(({ stream }) => stream)).map(
    ([stream, count]) => `${countWithNoun(count, "order")} of boros itself to the stream "${stream}"`,
  );
  return [...asked, ...byItself];
}

function describeEvents(rows: readonly unknown[]): string[] {
  const streams = rows.map((row) => RowOfStreamSchema.parse(row).stream);
  return countRowsOfEachStream(streams).map(
    ([stream, count]) => `${countWithNoun(count, "event")} of the stream "${stream}"`,
  );
}

function describeEffectCarriedOut(row: unknown): string {
  const { stream, body } = RowOfEffectSchema.parse(row);
  const named = EffectNamedSchema.safeParse(jsonIn(body));
  const words = named.success ? WORDS_OF_EFFECTS.get(named.data.kind) : undefined;
  return `${words ?? "something that this boros cannot read"}, carried out for the stream "${stream}"`;
}

function describeInstallationRecord(row: unknown, { taken }: MoveToGiveUp): string[] {
  const { name, body } = RowOfRecordSchema.parse(row);
  if (name === taken) return [];
  const [record] = installationRecordIn({ body });
  switch (record?.kind) {
    case "updateRefused":
      return [`the refusal of the update to commit ${record.tried}`];
    case "runtimeMoved":
      return [`the move of boros from commit ${record.left} to commit ${record.taken}`];
    case "started":
    case undefined:
      return ["a record of the installation that this boros cannot read"];
  }
}

function describeOrderToHoldBack(row: unknown): string {
  const { lifted_at: liftedAt, body, ...scope } = RowOfOrderSchema.parse(row);
  const ordered = OrderNamedSchema.safeParse(jsonIn(body));
  const what = ordered.success
    ? `the order to ${ordered.data.kind}`
    : "an order that this boros cannot read, of";
  const whom = scope.project === "" ? "the installation" : nameProject(scope);
  return `${what} ${whom}${liftedAt === null ? "" : ", and that it was lifted"}`;
}

function describeNotifications(rows: readonly unknown[]): string[] {
  const projects = rows.map((row) => nameProject(RowOfProjectSchema.parse(row)));
  return [...Map.groupBy(projects, (project) => project)].map(
    ([project, ofProject]) =>
      `${countWithNoun(ofProject.length, "notification")} of ${project}, or that ${ofProject.length === 1 ? "it was" : "they were"} read or settled`,
  );
}

function describeEntryOfInterview(row: unknown): string {
  const { kind, name, interview, ...origin } = RowOfInterviewSchema.parse(row);
  const ofInterview = `of the interview "${interview}" of ${nameProject(origin)}`;
  switch (kind) {
    case "run":
      return `what the run "${name}" ${ofInterview} consumed`;
    case "answer":
      return `the answer ${ofInterview}, with the command as it was typed`;
    case "acceptance":
      return `the acceptance of the answer ${ofInterview}`;
    default:
      return `an entry that this boros cannot read ${ofInterview}`;
  }
}

export const ANSWER_FOR_EACH_TABLE: ReadonlyMap<string, AnswerForTable> = new Map<string, AnswerForTable>([
  ["commands", { counts: true, comparedOn: ["id"], describe: describeCommands }],
  ["events", { counts: true, comparedOn: ["stream", "sequence"], describe: describeEvents }],
  [
    "effects",
    {
      counts: true,
      comparedOn: ["id", "done"],
      onlyRowsWhere: "done = 1",
      describe: (rows) => rows.map(describeEffectCarriedOut),
    },
  ],
  ["streams", { counts: false, why: "which streams are open is worked out from the events" }],
  [
    "looks",
    {
      counts: true,
      comparedOn: ["organization", "project", "run"],
      describe: (rows) =>
        rows
          .map((row) => RowOfLookSchema.parse(row))
          .map(({ run, ...origin }) => `the look "${run}" at ${nameProject(origin)}`),
    },
  ],
  [
    "installation_records",
    {
      counts: true,
      comparedOn: ["kind", "name", "body"],
      onlyRowsWhere: "kind <> 'started'",
      describe: (rows, move) => rows.flatMap((row) => describeInstallationRecord(row, move)),
    },
  ],
  [
    "queue_stops",
    {
      counts: true,
      comparedOn: ["organization", "project", "id", "body"],
      describe: (rows) =>
        rows.map(
          (row) => `what is known of a stop of the queue of ${nameProject(RowOfProjectSchema.parse(row))}`,
        ),
    },
  ],
  [
    "checks_on_trunks",
    {
      counts: true,
      comparedOn: ["organization", "project", "trunk", "gate", "body"],
      describe: (rows) =>
        rows
          .map((row) => RowOfCheckSchema.parse(row))
          .map(
            ({ trunk, gate, ...origin }) =>
              `what the check "${gate}" said of commit ${trunk} of ${nameProject(origin)}`,
          ),
    },
  ],
  ["open_troubles", { counts: false, why: "the open troubles are only about the version that is given up" }],
  [
    "orders_to_hold_back",
    {
      counts: true,
      comparedOn: ["id", "owner_told_at", "last_notice_not_taken_at", "lifted_at", "body"],
      describe: (rows) => rows.map(describeOrderToHoldBack),
    },
  ],
  [
    "facts_of_places",
    { counts: false, why: "the facts of the places are readings of the machine, which it soon gives again" },
  ],
  [
    "interviews",
    {
      counts: true,
      comparedOn: ["organization", "project", "kind", "name"],
      describe: (rows) => rows.map(describeEntryOfInterview),
    },
  ],
  [
    "entry_batches",
    {
      counts: false,
      why: "a batch of streams that is not known is only gathered again, from the first of the line",
    },
  ],
  [
    "notifications",
    { counts: true, comparedOn: ["id", "read_at", "settled_at"], describe: describeNotifications },
  ],
  [
    "progress_of_notifications",
    { counts: false, why: "how far the notifications went only says where to go on from" },
  ],
]);
