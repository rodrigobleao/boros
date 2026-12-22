import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { installTestProject, TEST_POLICY_FILE, type TestInstallation } from "./testing/installation.ts";

const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

/** How often the test asks the API where the stream is, and for how long at most. */
const POLL_MS = 100;
const POLLS = 300;

let installed: TestInstallation;
let serving: ChildProcess | undefined;
beforeEach(async () => {
  installed = await installTestProject();
  writeFileSync(
    join(installed.folder, "project.json"),
    JSON.stringify({ ...installed.project, repository: "project.git" }),
  );
  writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
});
afterEach(() => {
  serving?.kill("SIGKILL");
  serving = undefined;
  installed.remove();
});

const withProject = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

function boros(...args: string[]) {
  return spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...args], {
    cwd: installed.folder,
    encoding: "utf8",
  });
}

/** Makes a token with the real command, and answers it as the command printed it. */
function tokenFor(name: string, organization: string, ...grants: string[]): string {
  const asked = grants.flatMap((grant) => ["--grant", grant]);
  const made = boros("token", "--data", "data", "--name", name, "--organization", organization, ...asked);
  expect(made.status).toBe(0);
  return made.stdout.trim();
}

/** Starts `boros serve` on a port the system chooses, and answers the address it printed. */
async function startServing(): Promise<string> {
  const child = spawn(
    process.execPath,
    [...NODE_FLAGS, BOROS, "serve", "--listen", "127.0.0.1:0", ...withProject],
    { cwd: installed.folder, stdio: ["ignore", "pipe", "inherit"] },
  );
  serving = child;
  for await (const line of createInterface({ input: child.stdout })) {
    const [, url] = /^listening on (http:\/\/\S+)$/.exec(line) ?? [];
    if (url) return url;
  }
  throw new Error("boros ended before it listened.");
}

const SubmittedSchema = z.object({ stream: z.string(), result: z.string() });
const ViewSchema = z.object({ status: z.string(), commit: z.string().optional() });

/** A request whose one step is a script, so that no model is needed to carry it out. */
const scripted = {
  intent: "Sell books in the shop.",
  stream: "books",
  steps: [
    {
      title: "Add the book model",
      instructions: JSON.stringify({ actions: [{ kind: "write", path: "model.txt", content: "a book\n" }] }),
    },
  ],
};

describe("the token command", () => {
  it(
    "shows a token once, and keeps only its digest, in a file that only its owner reads",
    async () => {
      const token = tokenFor("ana", "acme", "shop:requester", "*:viewer");
      expect(token).toMatch(/^boros_[A-Za-z0-9_-]{43}$/);

      const file = join(installed.folder, "data", "access.yaml");
      const kept = readFileSync(file, "utf8");
      expect(kept).not.toContain(token);
      expect(kept).toMatch(/sha256: [0-9a-f]{64}/);
      expect(kept).toContain("role: requester");
      expect(statSync(file).mode & 0o777).toBe(0o600);
    },
    TIMEOUT_MS,
  );

  it(
    "refuses a role that does not exist, a second token of the same name, and a token with no grant",
    async () => {
      expect(
        boros("token", "--data", "data", "--name", "ana", "--organization", "acme", "--grant", "shop:owner")
          .status,
      ).toBe(1);
      tokenFor("ana", "acme", "shop:viewer");
      const again = boros(
        "token",
        "--data",
        "data",
        "--name",
        "ana",
        "--organization",
        "acme",
        "--grant",
        "shop:viewer",
      );
      expect(again.status).toBe(1);
      expect(again.stderr).toContain("already a token named ana");
      expect(boros("token", "--data", "data", "--name", "bia", "--organization", "acme").status).toBe(2);
    },
    TIMEOUT_MS,
  );

  it(
    "writes a date for --days, refuses a bad count, and writes none when it is left out",
    async () => {
      const file = join(installed.folder, "data", "access.yaml");
      const dayMs = 86_400_000;
      const before = Date.now();
      const made = boros(
        ...["token", "--data", "data", "--name", "ana", "--organization", "acme", "--grant", "shop:viewer"],
        ...["--days", "30"],
      );
      expect(made.status).toBe(0);
      const [, written] = /expiresAt: (\d+)/.exec(readFileSync(file, "utf8")) ?? [];
      const expiresAt = Number(written);
      expect(expiresAt).toBeGreaterThanOrEqual(before + 30 * dayMs);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + 30 * dayMs);

      for (const days of ["0", "-3", "1.5", "soon", "", "36501", "1000000000"]) {
        const bad = boros(
          ...["token", "--data", "data", "--name", "bia", "--organization", "acme", "--grant", "shop:viewer"],
          ...[`--days=${days}`],
        );
        expect(bad.status).toBe(2);
      }

      tokenFor("cai", "acme", "shop:viewer");
      const kept = readFileSync(file, "utf8");
      expect(kept.match(/expiresAt/g)).toHaveLength(1);
      expect(kept).toContain("name: cai");
    },
    TIMEOUT_MS,
  );
});

describe("the serve command", () => {
  it(
    "takes a request over HTTP, carries it out into the trunk, and ends when it is told to",
    async () => {
      const token = tokenFor("ana", "acme", "shop:requester");
      const outsider = tokenFor("rui", "rival", "*:admin");
      const url = await startServing();
      const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

      const submitted = await fetch(`${url}/v1/projects/shop/requests`, {
        method: "POST",
        headers,
        body: JSON.stringify(scripted),
      });
      expect(submitted.status).toBe(202);
      expect(SubmittedSchema.parse(await submitted.json())).toEqual({ stream: "books", result: "accepted" });

      let view = { status: "unknown" };
      for (let poll = 0; poll < POLLS && view.status !== "merged" && view.status !== "parked"; poll++) {
        await sleep(POLL_MS);
        view = ViewSchema.parse(
          await (await fetch(`${url}/v1/projects/shop/streams/books`, { headers })).json(),
        );
      }
      expect(view.status).toBe("merged");
      expect(await fileAt(installed.project.repository, "main", "model.txt")).toBe("a book");

      // Someone of another organization finds nothing here, with a token that is good.
      const theirs = await fetch(`${url}/v1/projects/shop/streams/books`, {
        headers: { authorization: `Bearer ${outsider}` },
      });
      expect(theirs.status).toBe(404);

      // The same boros answers the command line too, while it serves.
      expect(boros("status", ...withProject).stdout).toMatch(/^books {2}merged at /);

      serving?.kill("SIGTERM");
      const [code] = await once(serving ?? process, "exit");
      expect(code).toBe(0);
      expect(existsSync(join(installed.folder, "data", "run.lock"))).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "takes a token whose date is to come, and answers one whose date has passed like one nobody knows",
    async () => {
      const file = join(installed.folder, "data", "access.yaml");
      const asked = ["--data", "data", "--organization", "acme", "--grant", "shop:viewer", "--days", "1"];
      const good = boros("token", "--name", "ana", ...asked).stdout.trim();
      const expired = boros("token", "--name", "bia", ...asked).stdout.trim();
      // The second token was made a long time ago: its date is the first instant there is after none.
      const dates = [...readFileSync(file, "utf8").matchAll(/expiresAt: \d+/g)];
      expect(dates).toHaveLength(2);
      const written = readFileSync(file, "utf8");
      const at = dates[1]?.index ?? 0;
      writeFileSync(
        file,
        `${written.slice(0, at)}expiresAt: 1${written.slice(at + (dates[1]?.[0].length ?? 0))}`,
      );

      const url = await startServing();
      const answer = async (token: string) => {
        const response = await fetch(`${url}/v1/projects/shop/streams`, {
          headers: { authorization: `Bearer ${token}` },
        });
        return { status: response.status, body: await response.text() };
      };
      expect((await answer(good)).status).toBe(200);
      const refused = await answer(expired);
      expect(refused.status).toBe(401);
      expect(refused).toEqual(await answer("boros_not-a-real-token"));
    },
    TIMEOUT_MS,
  );

  it(
    "refuses to serve where another boros is working",
    async () => {
      tokenFor("ana", "acme", "shop:requester");
      await startServing();
      const second = boros("serve", "--listen", "127.0.0.1:0", ...withProject);
      expect(second.status).toBe(1);
      expect(second.stderr).toContain("Another boros is working in this folder");
    },
    TIMEOUT_MS,
  );
});
