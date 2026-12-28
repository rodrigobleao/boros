import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { isIPv6 } from "node:net";
import { type AccessFile, AccessFileSchema, createApi, mintToken, TokenAccess } from "@boros/api";
import { type Application, type Clock, recordStartOfBoros, saidBy, workUntilTold } from "@boros/application";
import { InstantSchema, isThisMachine, MS_PER_DAY } from "@boros/kernel";
import { parse, stringify } from "yaml";
import { BACKUP_LOOK_EVERY_MS, DailyBackups } from "../backups/daily-backups.ts";
import { EXIT_TO_RUN_TAKEN_UPDATE, VERSION } from "../constants.ts";
import { acquireInstanceLock } from "../installation/instance-lock.ts";
import { READING_EVERY_MS, Readings } from "../shared/readings.ts";
import {
  followTrunkWhileServing,
  type TakenUpdate,
  type TrunkFollowedWhileServing,
  takeReadyCopyOrElse,
} from "../updates/self-updates.ts";
import { WATCHING_EVERY_MS, watchTheLog } from "./log-watch.ts";
import { PROPOSING_EVERY_MS, Proposals } from "./proposals.ts";
import { Shelvings } from "./shelvings.ts";
import { startWakeTimer, Wakes } from "./wakes.ts";
import { type PassRecord, SERVING_WATCH, Watch, type Watching } from "./watch.ts";

/** Only the owner of the file reads and writes it: it says who may call the API. */
const ACCESS_FILE_MODE = 0o600;

/** What the trouble of a request that boros failed to serve is about. */
const THE_API = "the API";

/** The address the API listens on when none is given: this machine only. */
export const DEFAULT_LISTEN = "127.0.0.1:8787";

const MAX_PORT = 65_535;

export const USUAL_PACES = [
  READING_EVERY_MS,
  PROPOSING_EVERY_MS,
  WATCHING_EVERY_MS,
  SERVING_WATCH,
  BACKUP_LOOK_EVERY_MS,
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

/**
 * Serves the API and works, as the one boros of a data folder, until it is closed. What is asked of
 * the projects outside boros is read when it starts and then every `readingEveryMs`, and what
 * boros asks of them by itself is looked for when it starts and then every `proposingEveryMs`. Where
 * the log ends is read every `watchingEveryMs`, so that what another process wrote to the store, such
 * as an order of the command line, wakes the work as a call of the API does. Its database, at
 * `<dataDir>/boros.db`, is backed up once a day into the folder of backups of the data folder, unless
 * the policy keeps no backup: whether one is due is looked at every `backupLookEveryMs`. The streams
 * that stopped for long give the folders of their workspaces back while nothing works. A pass of the
 * work that is under way for longer than the policy allows ends the process, so that the service
 * starts boros again. Closing ends once the reading, the look, the watch of the log and the backup
 * under way have ended, so nothing asks the projects, the inbox or the store for them after it. The
 * work is watched until then, so a boros that is stuck as it closes ends too. Closing does not wait
 * for a run under way: a run is a job that outlives boros, goes on in its own processes, and the next
 * boros finds it again.
 */
export async function serve(
  app: Application,
  dataDir: string,
  access: AccessFile,
  listen: string,
  readingEveryMs: number = READING_EVERY_MS,
  proposingEveryMs: number = PROPOSING_EVERY_MS,
  watchingEveryMs: number = WATCHING_EVERY_MS,
  watching: Watching = SERVING_WATCH,
  backupLookEveryMs: number = BACKUP_LOOK_EVERY_MS,
  followedTrunk?: TrunkFollowedWhileServing,
): Promise<Serving> {
  const { host, port } = addressOf(listen);
  const lock = await acquireInstanceLock(dataDir);
  const wakes = new Wakes();
  const watch = new Watch(app, watching);
  const start = { version: VERSION, commit: app.startConditions?.borosCommit, at: app.clock.now() };
  const server = createApi({
    app,
    access: new TokenAccess(access, app.clock),
    version: start.version,
    commit: start.commit,
    since: start.at,
    lastPassEndedAt: () => watch.passesSoFar().lastEndedAt,
    onWork: () => wakes.wake(),
    // Whoever asked is told nothing of why, so each request that failed is said: its trouble is
    // over as soon as it is answered, and the next one is another.
    onFailure: (failure) => {
      app.troubles.tell(THE_API, [saidBy(failure)]);
      app.troubles.tell(THE_API, []);
    },
  });
  const shelvings = new Shelvings(app);
  const door = Promise.withResolvers<Serving>();
  const following = followedTrunk && followTrunkWhileServing(app, start.commit, followedTrunk);
  const restartToRunTakenCopy = async ({ whyBorosEnds }: TakenUpdate): Promise<undefined> => {
    const { close } = await door.promise;
    watching.ending.say(whyBorosEnds);
    await close();
    watching.ending.end(EXIT_TO_RUN_TAKEN_UPDATE);
  };
  const working = workUntilTold(app, {
    // The door opens once what a boros that died left under way is ended, and before the work.
    before: async () => {
      await recordStartOfBoros(app, start);
      const url = await listening(server, host, port);
      // What is asked of the projects outside boros is read now and then, and wakes the work.
      const readings = new Readings(app).every(readingEveryMs, () => wakes.wake());
      // So is the work of the projects, in which boros finds what to ask of them by itself.
      const proposals = new Proposals(app).every(proposingEveryMs, () => wakes.wake());
      // And what another process wrote to the store, which nothing else would tell this one.
      const logWatch = watchTheLog(app, watchingEveryMs, () => wakes.wake());
      // And the database is backed up when its daily backup is due.
      const { keepCount } = app.policy.backup;
      const backups =
        keepCount > 0 ? new DailyBackups(app, dataDir, keepCount).every(backupLookEveryMs) : undefined;
      const trunkLooks = following?.startLooks(() => wakes.wake());
      // The watch of the passes starts with the work: what the start of boros waits for is not a pass.
      watch.start();
      door.resolve({
        url,
        passes: () => watch.passesSoFar(),
        close: async () => {
          const ended = Promise.all([
            readings.stop(),
            proposals.stop(),
            logWatch.stop(),
            backups?.stop(),
            trunkLooks?.stop(),
          ]);
          wakes.close();
          server.closeAllConnections();
          try {
            await Promise.all([ended, new Promise((resolve) => server.close(resolve))]);
          } finally {
            // Last, since what closing waits for may be stuck too, and then only the watch ends the process.
            watch.stop();
            lock.release();
          }
        },
      });
    },
    wait: (ms) => wakes.wait(ms),
    asked: () => wakes.asked(),
    startWakeTimer,
    whenIdle: () => takeReadyCopyOrElse(following, restartToRunTakenCopy, () => shelvings.whenIdle()),
    passes: watch.hooks,
    // A boros that serves goes on after a failure of its work, which is told as a trouble.
    afterFailure: "goesOn",
  });
  working.catch(door.reject);
  try {
    return await door.promise;
  } catch (error) {
    lock.release();
    throw error;
  }
}
