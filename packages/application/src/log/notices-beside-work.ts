import { type Instant, InstantSchema, MS_PER_MINUTE, type Policy } from "@boros/kernel";
import type { Application, Awaitable, NoticeOfNoStream, Notifier, WorkTransaction } from "../ports.ts";
import { describeFailureToRecord, saidBy, subjectThatMayWorkAgain } from "./troubles.ts";

export type NoticeAhead = {
  readonly id: string;
  readonly dueAt: Instant;
  readonly project: Parameters<Notifier["announce"]>[0];
  readonly troubleSubject: string;
  readonly whyOwnerIsTold: string;
  readonly whenSentAgain: string;
  readonly write: (tx: WorkTransaction) => Promise<NoticeOfNoStream | undefined>;
  readonly keepTaken: (tx: WorkTransaction, instant: Instant) => Awaitable<void>;
  readonly keepNotTaken: (tx: WorkTransaction, instant: Instant) => Awaitable<void>;
};

export type ReadNoticesAhead = (
  app: Application,
  idsNotRecorded: ReadonlySet<string>,
) => Promise<readonly NoticeAhead[]>;

type EndOfSending =
  { readonly kind: "taken" | "nothing_to_say" } | { readonly kind: "not_taken"; readonly said: string };

export function noticeDueAt(
  told: { readonly since: Instant; readonly lastNoticeNotTakenAt?: Instant | undefined },
  { revisit }: Policy,
): Instant {
  if (told.lastNoticeNotTakenAt === undefined) return told.since;
  return InstantSchema.parse(told.lastNoticeNotTakenAt + revisit.afterMinutes * MS_PER_MINUTE);
}

async function sendNoticeAhead(app: Application, ahead: NoticeAhead): Promise<EndOfSending> {
  try {
    const notice = await app.store.transaction(ahead.write);
    if (notice === undefined) return { kind: "nothing_to_say" };
    await app.notifier.announce(ahead.project, notice);
    return { kind: "taken" };
  } catch (failure) {
    return { kind: "not_taken", said: saidBy(failure) };
  }
}

async function tellOwnerBesideWork(app: Application, ahead: NoticeAhead): Promise<{ isRecorded: boolean }> {
  const sending = await sendNoticeAhead(app, ahead);
  if (sending.kind === "nothing_to_say") return { isRecorded: true };
  const at = app.clock.now();
  const keep = sending.kind === "taken" ? ahead.keepTaken : ahead.keepNotTaken;
  const notKept = await describeFailureToRecord(app.store.transaction((tx) => keep(tx, at)));
  const notTaken =
    sending.kind === "not_taken"
      ? [`The notice was not taken, and is sent again ${ahead.whenSentAgain}. ${sending.said}`]
      : [];
  app.troubles.tell(
    subjectThatMayWorkAgain(ahead.troubleSubject),
    [...notTaken, ...notKept].map((words) => `${ahead.whyOwnerIsTold} ${words}`),
  );
  return { isRecorded: notKept.length === 0 };
}

export class NoticesBesideWork {
  private readonly app: Application;
  private readonly kindsOfNotice: readonly ReadNoticesAhead[];
  private readonly underWay = new Map<string, Promise<void>>();
  private readonly idsNotRecorded = new Set<string>();

  constructor(app: Application, kindsOfNotice: readonly ReadNoticesAhead[]) {
    this.app = app;
    this.kindsOfNotice = kindsOfNotice;
  }

  listUnderWay(): readonly Promise<void>[] {
    return [...this.underWay.values()];
  }

  async tellTroublesAndFindNoticesDue(): Promise<NoticeAhead[]> {
    const underWayBeforeReading = new Set(this.underWay.keys());
    const ahead: NoticeAhead[] = [];
    for (const readNoticesAhead of this.kindsOfNotice)
      ahead.push(...(await readNoticesAhead(this.app, this.idsNotRecorded)));
    const now = this.app.clock.now();
    return ahead.filter(
      ({ id, dueAt }) => dueAt <= now && !underWayBeforeReading.has(id) && !this.idsNotRecorded.has(id),
    );
  }

  startNotices(due: readonly NoticeAhead[]): void {
    if (this.app.closing?.hasBegun()) return;
    for (const each of due) {
      const { id } = each;
      const telling = tellOwnerBesideWork(this.app, each).then(({ isRecorded }) => {
        // why: a notice whose record cannot be written stays due, and would be sent again with no pause; held by "is sent once, and ends no work, when nothing of it can be recorded"
        if (!isRecorded) this.idsNotRecorded.add(id);
        this.underWay.delete(id);
      });
      this.underWay.set(id, telling);
      this.app.closing?.keepWorkUntilItEnds(telling);
    }
  }
}
