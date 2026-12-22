import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { type AccessFile, AccessFileSchema, createApi, mintToken, TokenAccess } from "@boros/api";
import { type Application, type Clock, nextWake, runUntilIdle, stopStrays } from "@boros/application";
import { type Grant, GrantSchema, InstantSchema, MS_PER_DAY, PrincipalSchema } from "@boros/kernel";
import { parse, stringify } from "yaml";
import { VERSION } from "./constants.ts";
import { acquireInstanceLock } from "./instance-lock.ts";

/** Only the owner of the file reads and writes it: it says who may call the API. */
const ACCESS_FILE_MODE = 0o600;

/** The address the API listens on when none is given: this machine only. */
export const DEFAULT_LISTEN = "127.0.0.1:8787";

export function loadAccess(path: string): AccessFile {
  if (!existsSync(path)) return AccessFileSchema.parse({});
  return AccessFileSchema.parse(parse(readFileSync(path, "utf8")) ?? {});
}

/** A grant as it is typed on the command line: a project, or `*`, and a role, as in `shop:requester`. */
function grantFrom(written: string): Grant {
  const [project, role] = written.split(":");
  return GrantSchema.parse({ project, role });
}

export type TokenRequest = {
  readonly name: string;
  readonly organization: string;
  readonly kind: string;
  readonly grants: readonly string[];
  /** For how many days the token works. For ever, when left out. */
  readonly days?: number | undefined;
};

/**
 * Makes a token for a person or a service and adds it to the access file. Answers the token, which
 * is shown this once: the file keeps only its digest.
 */
export function addToken(path: string, asked: TokenRequest, clock: Clock): string {
  const principal = PrincipalSchema.parse({
    actor: { kind: asked.kind, id: asked.name },
    organization: asked.organization,
    grants: asked.grants.map(grantFrom),
  });
  const file = loadAccess(path);
  if (file.tokens.some((entry) => entry.name === asked.name)) {
    throw new Error(`There is already a token named ${asked.name} in ${path}.`);
  }
  const { token, entry } = mintToken(
    asked.name,
    principal,
    asked.days === undefined ? undefined : InstantSchema.parse(clock.now() + asked.days * MS_PER_DAY),
  );
  writeFileSync(path, stringify({ tokens: [...file.tokens, entry] }), { mode: ACCESS_FILE_MODE });
  chmodSync(path, ACCESS_FILE_MODE);
  return token;
}

/**
 * Works whenever there is something to do: when it is told so, and when a runtime that could not
 * take work takes it again. One round at a time: a call that arrives during a round asks for
 * another one after it.
 */
class Worker {
  private readonly app: Application;
  private readonly onFailure: (error: unknown) => void;
  private round: Promise<void> | undefined;
  private again = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(app: Application, onFailure: (error: unknown) => void) {
    this.app = app;
    this.onFailure = onFailure;
  }

  wake(): void {
    if (this.round) {
      this.again = true;
      return;
    }
    this.round = this.work().finally(() => {
      this.round = undefined;
    });
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private async work(): Promise<void> {
    clearTimeout(this.timer);
    do {
      this.again = false;
      await runUntilIdle(this.app).catch(this.onFailure);
    } while (this.again);
    const at = await nextWake(this.app);
    if (at === undefined) return;
    this.timer = setTimeout(() => this.wake(), Math.max(0, at - this.app.clock.now()));
    this.timer.unref();
  }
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
 * was under way goes on in its own processes, and the next boros finds it again.
 */
export async function serve(
  app: Application,
  dataDir: string,
  access: AccessFile,
  listen: string,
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
  const worker = new Worker(app, report);
  const server = createApi({
    app,
    access: new TokenAccess(access, app.clock),
    version: VERSION,
    onWork: () => worker.wake(),
    onFailure: report,
  });
  try {
    // What a boros that died left under way for a stream that no longer waits for it is ended first.
    await stopStrays(app);
    const url = await listening(server, host, port);
    worker.wake();
    return {
      url,
      close: async () => {
        worker.stop();
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        lock.release();
      },
    };
  } catch (error) {
    lock.release();
    throw error;
  }
}
