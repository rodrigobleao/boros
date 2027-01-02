import {
  type CommitId,
  type Instant,
  InstantSchema,
  MINUTES_PER_HOUR,
  MS_PER_MINUTE,
  type Policy,
} from "@boros/kernel";
import { z } from "zod";
import { gigabytesIn, readDisk } from "../installation/disk.ts";
import { BACKUP_LOOK_EVERY_MS, type LastGoodPass } from "../installation/vital-signs.ts";
import type { Application } from "../ports.ts";
import { listStandingQueueStops } from "../queue/tell-stopped-queues.ts";
import { countWithNoun, writeInstantAsDate } from "../shared/text.ts";

const MS_PER_HOUR = MINUTES_PER_HOUR * MS_PER_MINUTE;

export const NAMES_OF_CHECKS = [
  "the work",
  "the last backup",
  "the disk",
  "the queue",
  "the version",
] as const;

const whatEveryCheckSays = {
  name: z.enum(NAMES_OF_CHECKS),
  seen: z.string().min(1),
  since: InstantSchema.optional(),
};
const advice = z.string().min(1);

export const CheckOfHealthSchema = z
  .discriminatedUnion("status", [
    z.strictObject({ ...whatEveryCheckSays, status: z.literal("pass") }),
    z.strictObject({ ...whatEveryCheckSays, status: z.literal("warn"), advice }),
    z.strictObject({ ...whatEveryCheckSays, status: z.literal("fail"), advice }),
  ])
  .readonly();
export type CheckOfHealth = z.infer<typeof CheckOfHealthSchema>;

type Reading<Value> = { readonly kind: "read"; readonly value: Value } | { readonly kind: "unread" };

async function readOrAnswerUnread<Value>(read: () => Promise<Value>): Promise<Reading<Value>> {
  try {
    return { kind: "read", value: await read() };
  } catch {
    return { kind: "unread" };
  }
}

const NAME_OF_CHECK_OF_WORK = "the work";

function findWhyNoneIsAtWork(atWork: Reading<boolean>): CheckOfHealth | undefined {
  const name = NAME_OF_CHECK_OF_WORK;
  switch (atWork.kind) {
    case "unread":
      return {
        name,
        status: "fail",
        seen: "Whether a boros is at work in the data folder could not be read.",
        advice: "Run `boros doctor`, which looks at the data folder and at who works in it.",
      };
    case "read":
      if (atWork.value) return undefined;
      return {
        name,
        status: "fail",
        seen: "No boros is at work, so no work goes on and no backup is taken.",
        advice:
          "Start it with `boros serve`. When the service is to run it, `boros service status` says whether it is installed and running.",
      };
  }
}

function judgeLastPass(lastPass: Reading<LastGoodPass>, { health }: Policy, now: Instant): CheckOfHealth {
  const name = NAME_OF_CHECK_OF_WORK;
  if (lastPass.kind === "unread")
    return {
      name,
      status: "fail",
      seen: "When a pass of the work last ended well could not be read.",
      advice:
        "The next pass that ends well writes it again. If this stays, run `boros doctor`, which looks at the data folder.",
    };
  if (lastPass.value.kind === "none")
    return {
      name,
      status: "fail",
      seen: "A boros is at work, and no pass of its work is known to have ended well.",
      advice:
        "One that has just started needs a moment for its first pass. If this stays, run `boros status`, which lists what goes wrong.",
    };
  const since = lastPass.value.endedWellAt;
  const limit = `the ${countWithNoun(health.passMinutes, "minute")} of health.passMinutes of the policy`;
  if (now - since > health.passMinutes * MS_PER_MINUTE)
    return {
      name,
      status: "fail",
      seen: `A boros is at work, and the last pass of its work that ended well is older than ${limit}.`,
      advice:
        "Run `boros status`, which lists what goes wrong. If nothing there says why, end boros and start it again: the work under way is found again.",
      since,
    };
  const seen = `A boros is at work, and the last pass of its work ended well within ${limit}.`;
  return { name, status: "pass", seen, since };
}

export async function checkWork(
  { vitalSigns, policy }: Pick<Application, "vitalSigns" | "policy">,
  now: Instant,
): Promise<CheckOfHealth> {
  const atWork = await readOrAnswerUnread(() => vitalSigns.isBorosAtWork());
  const lastPass = await readOrAnswerUnread(() => vitalSigns.whenLastPassEndedWell());
  const noneAtWork = findWhyNoneIsAtWork(atWork);
  const judgedByLastPass = judgeLastPass(lastPass, policy, now);
  if (noneAtWork === undefined) return judgedByLastPass;
  const { since } = judgedByLastPass;
  return since === undefined ? noneAtWork : { ...noneAtWork, since };
}

function isBackupLate(takenAt: Instant, { backup }: Policy, now: Instant): boolean {
  // why: a backup is taken at a look, so one that was just due waits for the next; held by "passes until the newest backup is as old as its interval and one look together, and warns from then on"
  return now - takenAt >= backup.everyHours * MS_PER_HOUR + BACKUP_LOOK_EVERY_MS;
}

const HOW_BACKUP_IS_TAKEN =
  "A boros that serves takes one at its hourly look. When `boros status` lists one that failed, mend what it says and start boros again, which then tries at once.";

export async function checkLastBackup(
  { vitalSigns, policy }: Pick<Application, "vitalSigns" | "policy">,
  now: Instant,
): Promise<CheckOfHealth> {
  const name = "the last backup";
  if (policy.backup.keepCount === 0)
    return {
      name,
      status: "pass",
      seen: "boros takes no backup by itself, since backup.keepCount of the policy is 0.",
    };
  const newest = await readOrAnswerUnread(() => vitalSigns.whenNewestBackupWasTaken(now));
  if (newest.kind === "unread")
    return {
      name,
      status: "warn",
      seen: "The backups of the database could not be read.",
      advice: "Run `boros doctor`, which looks at the backups and shows what the system said of them.",
    };
  if (newest.value === undefined)
    return {
      name,
      status: "warn",
      seen: "There is no backup of the database that was taken until now.",
      advice: HOW_BACKUP_IS_TAKEN,
    };
  const interval = `one is due every ${countWithNoun(policy.backup.everyHours, "hour")}, by backup.everyHours of the policy`;
  if (isBackupLate(newest.value, policy, now))
    return {
      name,
      status: "warn",
      seen: `The next backup of the database is late: ${interval}.`,
      advice: HOW_BACKUP_IS_TAKEN,
      since: newest.value,
    };
  return {
    name,
    status: "pass",
    seen: `The newest backup of the database is recent enough: ${interval}.`,
    since: newest.value,
  };
}

export async function checkDisk(app: Pick<Application, "disk" | "policy">): Promise<CheckOfHealth> {
  const name = "the disk";
  const floor = app.policy.disk.floorGigabytes;
  if (floor === 0)
    return {
      name,
      status: "pass",
      seen: "The free space of the disk is not watched, since disk.floorGigabytes of the policy is 0.",
    };
  const reading = await readDisk(app);
  switch (reading.kind) {
    case "room":
      return {
        name,
        status: "pass",
        seen: `The disk of the data folder has at least the ${floor} GB free of disk.floorGigabytes of the policy.`,
      };
    case "short":
      return {
        name,
        status: "fail",
        seen: `The disk of the data folder has ${gigabytesIn(reading.freeBytes)} GB free, under the ${floor} GB of disk.floorGigabytes of the policy, so no run, gate or review starts.`,
        advice: "Free space on that disk: the work goes on by itself once there is room.",
      };
    case "unread":
      return {
        name,
        status: "warn",
        seen: "The free space of the disk of the data folder could not be read.",
        advice: "Run `boros doctor`, which looks at that disk and shows what the system said of it.",
      };
  }
}

export async function checkQueue(app: Pick<Application, "store" | "projects">): Promise<CheckOfHealth> {
  const name = "the queue";
  const stops = await readOrAnswerUnread(() => listStandingQueueStops(app));
  if (stops.kind === "unread")
    return {
      name,
      status: "fail",
      seen: "Whether the queue of a project is stopped could not be read from the store.",
      advice: "Run `boros doctor`, which looks at the database and shows what is wrong with it.",
    };
  const [first, ...others] = stops.value.toSorted((one, other) => one.since - other.since);
  if (first === undefined) return { name, status: "pass", seen: "The queue of no project is stopped." };
  const stopped = [first, ...others].map(
    ({ project, since }) =>
      `The queue of the project ${project} has been stopped since ${writeInstantAsDate(since)}.`,
  );
  return {
    name,
    status: "warn",
    seen: stopped.join(" "),
    advice:
      "`boros status` says which command could not run and what it printed. Mend what that command needs: the queue goes on by itself once a rehearsal of the trunk passes.",
    since: first.since,
  };
}

function findCommitOfLastStart({ store }: Pick<Application, "store">): Promise<CommitId | undefined> {
  return store.transaction(async (tx) => {
    const records = await tx.installationRecords();
    return records.findLast((record) => record.kind === "started")?.commit;
  });
}

export async function checkVersion({
  store,
  vitalSigns,
}: Pick<Application, "store" | "vitalSigns">): Promise<CheckOfHealth> {
  const name = "the version";
  const standing = await readOrAnswerUnread(async () => {
    const running = await findCommitOfLastStart({ store });
    if (running === undefined) return { kind: "commitNotKnown" } as const;
    return vitalSigns.findStandingOfRunningVersion(running);
  });
  if (standing.kind === "unread")
    return {
      name,
      status: "warn",
      seen: "Whether the version that runs proved itself could not be read.",
      advice:
        "Run `boros doctor`, which looks at the database and the data folder. `boros service install`, run from the version that you choose, forgets what was kept of a trial.",
    };
  switch (standing.value.kind) {
    case "commitNotKnown":
      return {
        name,
        status: "warn",
        seen: "It is not known which commit of boros runs, so whether it proved itself cannot be told.",
        advice: "Start `boros serve` from a git checkout of boros: each start records the commit it runs.",
      };
    case "onTrial":
      return {
        name,
        status: "warn",
        seen: "The version that runs is on trial, and did not prove itself yet.",
        advice:
          "Wait for the trial to end: boros goes back by itself from a version that does not prove itself. `boros put-back` goes back now.",
      };
    case "unprovenAndStays":
      return {
        name,
        status: "warn",
        seen: "The version that runs did not prove itself, and stays since the previous one could not be put back.",
        advice:
          "Run `boros doctor` to see what does not work with it. `boros service install`, run from a version that works, puts that one in its place.",
        since: standing.value.since,
      };
    case "nothingAgainstIt":
      return { name, status: "pass", seen: "Nothing speaks against the version that runs." };
  }
}
