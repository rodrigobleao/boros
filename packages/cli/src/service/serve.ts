import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { isIPv6 } from "node:net";
import { type AccessFile, AccessFileSchema, createApi, mintToken, TokenAccess } from "@boros/api";
import {
  type Application,
  BACKUP_LOOK_EVERY_MS,
  type Clock,
  Closing,
  giveUpLongWaitsOnClosing,
  recordStartOfBoros,
  type Shift,
  saidBy,
  subjectOfMomentaryTroubles,
  workUntilTold,
} from "@boros/application";
import { type CommitId, InstantSchema, isThisMachine, MS_PER_DAY } from "@boros/kernel";
import { parse, stringify } from "yaml";
import { DailyBackups } from "../backups/daily-backups.ts";
import { EXIT_TO_RUN_TAKEN_UPDATE, VERSION } from "../constants.ts";
import { type Paced, READING_EVERY_MS, Readings } from "../shared/readings.ts";
import { findTrialThatHoldsVersion } from "../updates/held-version.ts";
import {
  followTrunkWhileServing,
  type TakenUpdate,
  type TrunkFollowedWhileServing,
  takeReadyCopyOrElse,
} from "../updates/self-updates.ts";
import { DAILY_READING_LOOK_EVERY_MS, DailyReadings } from "./daily-readings.ts";
import { takeDataFolderToWork } from "./data-folder-at-work.ts";
import { recordFirstPassThatEndedWell } from "./first-pass.ts";
import { workOnceTrialCloses } from "./hold-on-trial.ts";
import { ISSUES_LOOK_EVERY_MS, IssueReadings } from "./issue-readings.ts";
import { keepWhenLastPassEndedWell } from "./last-good-pass.ts";
import { WATCHING_EVERY_MS, watchTheLog } from "./log-watch.ts";
import { ReadingsInTurn } from "./readings-in-turn.ts";
import { Shelvings } from "./shelvings.ts";
import { startWakesWithinHealthLimit, startWakeTimer, Wakes } from "./wakes.ts";
import { type PassRecord, SERVING_WATCH, Watch, type Watching } from "./watch.ts";

/** Only the owner of the file reads and writes it: it says who may call the API. */
const ACCESS_FILE_MODE = 0o600;

/** What the trouble of a request that boros failed to serve is about. */
const SUBJECT_OF_THE_API = subjectOfMomentaryTroubles("the API");

/** The address the API listens on when none is given: this machine only. */
export const DEFAULT_LISTEN = "127.0.0.1:8787";

const MAX_PORT = 65_535;

export const USUAL_PACES = [
  READING_EVERY_MS,
  DAILY_READING_LOOK_EVERY_MS,
  WATCHING_EVERY_MS,
  SERVING_WATCH,
  BACKUP_LOOK_EVERY_MS,
  ISSUES_LOOK_EVERY_MS,
] as const;

export function loadAccess(path: string): AccessFile {
  if (!existsSync(path)) return AccessFileSchema.parse({});
  return AccessFileSchema.parse(parse(readFileSync(path, "utf8")) ?? {});
}

export type TokenRequest = {
  /** The name the token goes by: who the trail says asked. */
  readonly name: string;
  /** For how many days the token works. For ever, when left out. */
  readonly days?: number | undefined;
};

/**
 * Makes a token and adds it to the access file. Answers the token, which is shown this once: the
 * file keeps only its digest. Whoever holds it may do everything the API does.
 */
export function addToken(path: string, asked: TokenRequest, clock: Clock): string {
  const file = loadAccess(path);
  if (file.tokens.some((entry) => entry.name === asked.name)) {
    throw new Error(`There is already a token named ${asked.name} in ${path}.`);
  }
  const { token, entry } = mintToken(
    asked.name,
    asked.days === undefined ? undefined : InstantSchema.parse(clock.now() + asked.days * MS_PER_DAY),
  );
  writeFileSync(path, stringify({ tokens: [...file.tokens, entry] }), { mode: ACCESS_FILE_MODE });
  chmodSync(path, ACCESS_FILE_MODE);
  return token;
}

/** The URL of a host and a port. The colons of an IPv6 address are told from the one of the port by brackets. */
export function urlAt(host: string, port: number): string {
  return `http://${isIPv6(host) ? `[${host}]` : host}:${port}`;
}

function listening(server: Server, host: string, port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address();
      if (address === null || typeof address === "string") return reject(new Error("The API has no port."));
      resolve(urlAt(host, address.port));
    });
  });
}

export type Serving = {
  readonly url: string;
  /** What is known of the passes of the work: the one under way, and when the last one ended. */
  passes(): PassRecord;
  close(): Promise<void>;
};

/**
 * The host and the port of an address to listen on, or why it is not one. boros listens only on this
 * machine, whatever the installation asks: a host that names anywhere else is refused. The brackets
 * of an IPv6 address are not part of the host: Node takes one that has them for a name to look up.
 */
export function addressOf(listen: string): { readonly host: string; readonly port: number } {
  const separator = listen.lastIndexOf(":");
  const host = listen.slice(0, separator);
  const port = Number(listen.slice(separator + 1));
  if (separator <= 0 || !Number.isInteger(port) || port < 0 || port > MAX_PORT) {
    throw new Error(`The address to listen on is a host and a port, as in ${DEFAULT_LISTEN}.`);
  }
  if (!isThisMachine(host)) {
    throw new Error(
      `boros listens only on this machine, and ${host} is not it: name localhost, an address in 127.0.0.0/8 or [::1], as in ${DEFAULT_LISTEN}.`,
    );
  }
  return { host: host.replace(/^\[(.*)\]$/, "$1"), port };
}

export async function serve(
  composed: Application,
  dataDir: string,
  access: AccessFile,
  listen: string,
  readingEveryMs: number = READING_EVERY_MS,
  dailyReadingLookEveryMs: number = DAILY_READING_LOOK_EVERY_MS,
  watchingEveryMs: number = WATCHING_EVERY_MS,
  watching: Watching = SERVING_WATCH,
  backupLookEveryMs: number = BACKUP_LOOK_EVERY_MS,
  issuesLookEveryMs: number = ISSUES_LOOK_EVERY_MS,
  followedTrunk?: TrunkFollowedWhileServing,
): Promise<Serving> {
  const { host, port } = addressOf(listen);
  const running = composed.startConditions?.borosCommit;
  const trial = findTrialThatHoldsVersion(running, dataDir);
  let isHeld = trial !== undefined;
  const dataFolder = await takeDataFolderToWork(composed, dataDir);
  const closing = new Closing();
  const app = giveUpLongWaitsOnClosing(composed, closing);
  const wakes = new Wakes();
  const watch = new Watch(app, watching);
  const start = { version: VERSION, commit: running, at: app.clock.now() };
  const server = createApi({
    app,
    access: new TokenAccess(access, app.clock),
    version: start.version,
    commit: start.commit,
    since: start.at,
    lastPassEndedAt: () => watch.passesSoFar().lastEndedAt,
    takesOrders: () => !isHeld,
    onWork: () => wakes.wake(),
    // Whoever asked is told nothing of why, so each request that failed is said: its trouble is
    // over as soon as it is answered, and the next one is another.
    onFailure: (failure) => {
      app.troubles.tell(SUBJECT_OF_THE_API, [saidBy(failure)]);
    },
  });
  const shelvings = new Shelvings(app);
  const door = Promise.withResolvers<Serving>();
  const runtimeServed = { running, dataDir };
  const following = followedTrunk && followTrunkWhileServing(app, runtimeServed, followedTrunk);
  const restartToRunTakenCopy = async ({ whyBorosEnds }: TakenUpdate): Promise<undefined> => {
    const { close } = await door.promise;
    watching.ending.say(whyBorosEnds);
    // why: closing waits for the work to end, and the work waits for this moment of it; held by "ends when it takes a new version, once its work ended and the lock is free"
    void close().finally(() => watching.ending.end(EXIT_TO_RUN_TAKEN_UPDATE));
  };
  let besideWork: readonly Paced[] = [];
  let stopWakesWithinHealthLimit = () => {};
  const startUsualWork = () => {
    if (closing.hasBegun()) return;
    isHeld = false;
    const wakeWork = () => wakes.wake();
    const turns = new ReadingsInTurn(app);
    const { keepCount } = app.policy.backup;
    besideWork = [
      new Readings(app).every(readingEveryMs, wakeWork),
      new DailyReadings(app, turns).lookEvery(dailyReadingLookEveryMs),
      new IssueReadings(app, turns).lookEvery(issuesLookEveryMs),
      watchTheLog(app, watchingEveryMs, wakeWork),
      ...(keepCount > 0 ? [new DailyBackups(app, dataDir, keepCount).every(backupLookEveryMs)] : []),
      ...(following ? [following.startLooks(wakeWork)] : []),
    ];
    stopWakesWithinHealthLimit = startWakesWithinHealthLimit(wakes, app.policy.health.passMinutes);
    watch.start();
  };
  const closeOnceWorkEnded = async () => {
    closing.beginClosing();
    stopWakesWithinHealthLimit();
    const serverClosed = new Promise((resolve) => server.close(resolve));
    const endings = [working, ...besideWork.map((paced) => paced.stop()), serverClosed];
    wakes.close();
    server.closeAllConnections();
    try {
      await Promise.all(endings);
    } finally {
      await Promise.allSettled(endings);
      await dataFolder.giveBack();
      // why: what closing waits for may be stuck too, and then only the watch ends the process; held by "goes on watching while it closes, so that a boros stuck as it closes ends itself too"
      watch.stop();
    }
  };
  const openApi = async (): Promise<Serving> => {
    await recordStartOfBoros(app, start);
    return {
      url: await listening(server, host, port),
      passes: () => watch.passesSoFar(),
      close: closeOnceWorkEnded,
    };
  };
  const shiftOfUsualWork: Omit<Shift, "before"> = {
    wait: (ms) => wakes.wait(ms),
    asked: () => wakes.asked(),
    startWakeTimer,
    whenIdle: () => takeReadyCopyOrElse(following, restartToRunTakenCopy, () => shelvings.whenIdle()),
    passes: keepWhenLastPassEndedWell(
      recordFirstPassThatEndedWell(watch.hooks, app.troubles, dataDir, dataFolder.holder),
      app,
      dataDir,
    ),
    afterFailure: "goesOn",
  };
  const workFromTheStart = () =>
    workUntilTold(app, {
      ...shiftOfUsualWork,
      before: async () => {
        const serving = await openApi();
        startUsualWork();
        door.resolve(serving);
      },
    });
  const workOnTrial = async (commit: CommitId) => {
    door.resolve(await openApi());
    const { ending } = watching;
    const waitForNextLook = (ms: number) => wakes.wait(ms);
    const { holder } = dataFolder;
    const version = { app, closing, running: commit, dataDir, holder, ending, waitForNextLook };
    await workOnceTrialCloses(version, () =>
      workUntilTold(app, { ...shiftOfUsualWork, before: startUsualWork }),
    );
  };
  const working: Promise<void> = trial === undefined ? workFromTheStart() : workOnTrial(trial.taken);
  working.catch(door.reject);
  try {
    return await door.promise;
  } catch (error) {
    await dataFolder.giveBack();
    throw error;
  }
}
