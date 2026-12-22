import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type pg from "pg";

/**
 * A PostgreSQL of its own for tests: the real program, brought by a development dependency, with
 * its files in a temporary folder, started here and stopped here. It listens only on this machine
 * and touches no PostgreSQL that the machine may run.
 */
export type Cluster = {
  /** A new, empty database, and how to connect to it. */
  database(): Promise<pg.ClientConfig>;
  stop(): Promise<void>;
};

const USER = "boros";
const PASSWORD = "only-for-tests";
const HOST = "127.0.0.1";

/**
 * Settings of a server whose files nobody will read again: nothing is forced to the disk. A server
 * that keeps its promises to the disk took 4 seconds to stop in a container, and up to 10 under the
 * load of four, which is the limit a test gives its last step. This one took 0.3 and 1.5.
 */
const NOTHING_KEPT = ["-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off"];

/**
 * How long a test file waits for its cluster to stop. The slowest stop measured, under the load of
 * eight clusters in a container, took 7 seconds. A suite that passed is not failed by a slow goodbye.
 */
export const CLUSTER_STOP_TIMEOUT_MS = 60_000;

/** A port of this machine that nothing listens on right now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, HOST, () => {
      const address = probe.address();
      const port = address !== null && typeof address !== "string" ? address.port : undefined;
      probe.close(() => (port === undefined ? reject(new Error("No port was given.")) : resolve(port)));
    });
  });
}

/**
 * Starts the cluster. Answers nothing when the program is not there for this machine, or does not
 * start, so that a test can be skipped where there is nothing to prove.
 */
export async function startCluster(): Promise<Cluster | undefined> {
  const folder = mkdtempSync(join(tmpdir(), "boros-postgres-"));
  try {
    const { default: EmbeddedPostgres } = await import("embedded-postgres");
    const port = await freePort();
    const cluster = new EmbeddedPostgres({
      databaseDir: join(folder, "data"),
      user: USER,
      password: PASSWORD,
      port,
      persistent: false,
      postgresFlags: NOTHING_KEPT,
      onLog: () => {},
      onError: () => {},
    });
    await cluster.initialise();
    await cluster.start();
    let databases = 0;
    return {
      async database() {
        const name = `test_${++databases}`;
        await cluster.createDatabase(name);
        return { host: HOST, port, user: USER, password: PASSWORD, database: name };
      },
      async stop() {
        await cluster.stop();
        rmSync(folder, { recursive: true, force: true });
      },
    };
  } catch {
    rmSync(folder, { recursive: true, force: true });
    return undefined;
  }
}
