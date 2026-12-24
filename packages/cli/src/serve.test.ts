import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MAX_TOKEN_DAYS } from "./constants.ts";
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
function tokenFor(name: string): string {
  const made = boros("token", "--data", "data", "--name", name);
  expect(made.status).toBe(0);
  return made.stdout.trim();
}

/** Starts `boros serve` on a port the system chooses, and answers the address it printed. */
async function startServing(...more: string[]): Promise<string> {
  const child = spawn(
    process.execPath,
    [...NODE_FLAGS, BOROS, "serve", "--listen", "127.0.0.1:0", ...withProject, ...more],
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
      const token = tokenFor("ana");
      expect(token).toMatch(/^boros_[A-Za-z0-9_-]{43}$/);

      const file = join(installed.folder, "data", "access.yaml");
      const kept = readFileSync(file, "utf8");
      expect(kept).not.toContain(token);
      expect(kept).toMatch(/sha256: [0-9a-f]{64}/);
      expect(kept).toContain("name: ana");
      expect(statSync(file).mode & 0o777).toBe(0o600);
    },
    TIMEOUT_MS,
  );

  it(
    "refuses a second token of the same name, a token with no name, and an option of the roles there were",
    async () => {
      tokenFor("ana");
      const again = boros("token", "--data", "data", "--name", "ana");
      expect(again.status).toBe(1);
      expect(again.stderr).toContain("already a token named ana");
      expect(boros("token", "--data", "data").status).toBe(2);
      expect(boros("token", "--data", "data", "--name", "bia", "--grant", "shop:viewer").status).not.toBe(0);
      expect(readFileSync(join(installed.folder, "data", "access.yaml"), "utf8")).not.toContain("bia");
    },
    TIMEOUT_MS,
  );

  it(
    "writes a date for --days, refuses a bad count, and writes none when it is left out",
    async () => {
      const file = join(installed.folder, "data", "access.yaml");
      const dayMs = 86_400_000;
      const before = Date.now();
      const made = boros("token", "--data", "data", "--name", "ana", "--days", "30");
      expect(made.status).toBe(0);
      const [, written] = /expiresAt: (\d+)/.exec(readFileSync(file, "utf8")) ?? [];
      const expiresAt = Number(written);
      expect(expiresAt).toBeGreaterThanOrEqual(before + 30 * dayMs);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + 30 * dayMs);

      for (const days of ["0", "-3", "1.5", "soon", "", "36501", "1000000000"]) {
        const bad = boros("token", "--data", "data", "--name", "bia", `--days=${days}`);
        expect(bad.status).toBe(2);
        expect(bad.stderr).toBe(`boros: --days takes a whole number of days, from 1 to ${MAX_TOKEN_DAYS}\n`);
      }

      tokenFor("cai");
      const kept = readFileSync(file, "utf8");
      expect(kept.match(/expiresAt/g)).toHaveLength(1);
      expect(kept).toContain("name: cai");
      // The longest life a token may have is one it may be given.
      expect(boros("token", "--data", "data", "--name", "dan", `--days=${MAX_TOKEN_DAYS}`).status).toBe(0);
    },
    TIMEOUT_MS,
  );
});

describe("the serve command", () => {
  it(
    "takes a request over HTTP, carries it out into the trunk, and ends when it is told to",
    async () => {
      const token = tokenFor("ana");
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

      // The same boros answers the command line too, while it serves.
      expect(boros("status", ...withProject).stdout).toMatch(
        /^0 under way, 1 merged in the last 24 hours\nbooks {2}merged at /,
      );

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
      const asked = ["--data", "data", "--days", "1"];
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
    "carries on the feed of a project what `boros submit` records from a terminal while it serves",
    async () => {
      const token = tokenFor("ana");
      const url = await startServing();
      const feed = await fetch(`${url}/v1/projects/shop/feed`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(feed.status).toBe(200);
      const reader = feed.body?.getReader();
      const decoder = new TextDecoder();
      let read = "";
      const until = async (text: string) => {
        while (!read.includes(text)) read += decoder.decode((await reader?.read())?.value, { stream: true });
      };
      await until(":\n\n");

      // Another process writes to the store: the one that serves is told nothing, and finds it by asking.
      writeFileSync(join(installed.folder, "request.json"), JSON.stringify({ ...scripted, stream: "maps" }));
      expect(boros("submit", "request.json", ...withProject).stdout).toBe("maps  accepted\n");
      await until('"type":"StreamPlanned"');
      expect(read).toMatch(/\nid: 1\ndata: \{"meta":\{[^\n]*"stream":"maps"[^\n]*\n\n/);
      await reader?.cancel();
    },
    TIMEOUT_MS,
  );

  it(
    "serves every project it is given, each under its own name",
    async () => {
      const blog = { ...installed.project, id: "blog", repository: "project.git" };
      writeFileSync(join(installed.folder, "blog.json"), JSON.stringify(blog));
      const token = tokenFor("ana");
      const url = await startServing("--project", "blog.json");
      const headers = { authorization: `Bearer ${token}` };

      const theirs = await fetch(`${url}/v1/projects/blog/streams`, { headers });
      expect(theirs.status).toBe(200);
      expect(await theirs.json()).toEqual({ cursor: 0, streams: [] });
      const listed = await fetch(`${url}/v1/projects`, { headers });
      expect(await listed.json()).toMatchObject({ projects: [{ id: "shop" }, { id: "blog" }] });
      expect((await fetch(`${url}/v1/projects/shop/streams`, { headers })).status).toBe(200);
      expect((await fetch(`${url}/v1/projects/site/streams`, { headers })).status).toBe(404);
    },
    TIMEOUT_MS,
  );

  it(
    "says, in its look at the installation, the address that it was told to listen on",
    async () => {
      // The service of whoever runs the tests would be the one told: this boros gets a home of its own.
      vi.stubEnv("HOME", installed.folder);
      try {
        const token = tokenFor("ana");
        const url = await startServing();
        const looked = await fetch(`${url}/v1/checkup`, { headers: { authorization: `Bearer ${token}` } });
        expect(looked.status).toBe(200);
        expect(await looked.json()).toMatchObject({
          findings: expect.arrayContaining([
            {
              name: "listen address",
              status: "ok",
              seen: "boros listens on 127.0.0.1:0, which is this machine only: the address that the command line gives with `--listen`.",
            },
          ]),
        });
      } finally {
        vi.unstubAllEnvs();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "refuses to serve where another boros is working",
    async () => {
      tokenFor("ana");
      await startServing();
      const second = boros("serve", "--listen", "127.0.0.1:0", ...withProject);
      expect(second.status).toBe(1);
      expect(second.stderr).toContain("Another boros is working in this folder");
    },
    TIMEOUT_MS,
  );
});
