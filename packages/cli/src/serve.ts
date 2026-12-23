import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { type AccessFile, AccessFileSchema, createApi, mintToken, TokenAccess } from "@boros/api";
import { type Application, type Clock, workUntilTold } from "@boros/application";
import { InstantSchema, MS_PER_DAY } from "@boros/kernel";
import { parse, stringify } from "yaml";
import { VERSION } from "./constants.ts";
import { acquireInstanceLock } from "./instance-lock.ts";
import { READING_EVERY_MS, Readings } from "./readings.ts";
import { Wakes } from "./wakes.ts";

/** Only the owner of the file reads and writes it: it says who may call the API. */
const ACCESS_FILE_MODE = 0o600;

/** The address the API listens on when none is given: this machine only. */
export const DEFAULT_LISTEN = "127.0.0.1:8787";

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

function listening(server: Server, host: string, port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address();
      if (address === null || typeof address === "string") return reject(new Error("The API has no port."));
      resolve(`http://${host}:${address.port}`);
    });
  });
}

export type Serving = {
  readonly url: string;
  close(): Promise<void>;
};

/**
 * Serves the API and works, as the one boros of a data folder, until it is closed. The work that
 * was under way goes on in its own processes, and the next boros finds it again. What is asked of
 * the projects outside boros is read when it starts and then every `readingEveryMs`.
 */
export async function serve(
  app: Application,
  dataDir: string,
  access: AccessFile,
  listen: string,
  readingEveryMs: number = READING_EVERY_MS,
): Promise<Serving> {
  const separator = listen.lastIndexOf(":");
  const host = listen.slice(0, separator);
  const port = Number(listen.slice(separator + 1));
  if (separator <= 0 || !Number.isInteger(port) || port < 0) {
    throw new Error(`The address to listen on is a host and a port, as in ${DEFAULT_LISTEN}.`);
  }
  const lock = await acquireInstanceLock(dataDir);
  const report = (error: unknown) => {
    process.stderr.write(`boros: ${error instanceof Error ? error.message : String(error)}\n`);
  };
  const wakes = new Wakes();
  const server = createApi({
    app,
    access: new TokenAccess(access, app.clock),
    version: VERSION,
    onWork: () => wakes.wake(),
    onFailure: report,
  });
  const door = Promise.withResolvers<Serving>();
  const working = workUntilTold(app, {
    // The door opens once what a boros that died left under way is ended, and before the work.
    before: async () => {
      const url = await listening(server, host, port);
      // What is asked of the projects outside boros is read now and then, and wakes the work.
      const readings = new Readings(app).every(readingEveryMs, () => wakes.wake());
      door.resolve({
        url,
        close: async () => {
          readings.stop();
          wakes.close();
          server.closeAllConnections();
          await new Promise((resolve) => server.close(resolve));
          lock.release();
        },
      });
    },
    wait: (ms) => wakes.wait(ms),
    asked: () => wakes.asked(),
    onFailure: report,
  });
  working.catch(door.reject);
  try {
    return await door.promise;
  } catch (error) {
    lock.release();
    throw error;
  }
}
