import { fork } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { GitHub } from "./github";
import { DbOutbox, MemoryOutbox, outboxMarker } from "./outbox";
import { fileGitHub, readComments } from "./outbox-fake";

/** Run outbox-child.ts until its comment is on its way, then kill it with -9. */
async function killedWhileCommenting(
  dbPath: string,
  server: string,
  mode: "before" | "after",
): Promise<void> {
  const child = fork(join(import.meta.dirname, "outbox-child.ts"), [dbPath, server, mode], {
    execArgv: ["--import", "tsx"],
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const exited = new Promise<NodeJS.Signals | null>((resolve) =>
    child.on("exit", (_code, signal) => resolve(signal)),
  );
  await new Promise<void>((resolve, reject) => {
    child.on("message", () => resolve());
    child.on("exit", (code) => reject(new Error(`the child exited with ${code} before sending`)));
  });
  child.kill("SIGKILL");
  expect(await exited).toBe("SIGKILL");
}

describe("the GitHub write outbox", () => {
  for (const mode of ["after", "before"] as const)
    it(`replays after kill -9 without a duplicate comment (killed ${mode} GitHub took it)`, async () => {
      const dir = tempDir("outbox");
      const dbPath = join(dir, "state.db");
      const server = join(dir, "github.json");
      await killedWhileCommenting(dbPath, server, mode);
      expect(readComments(server)).toHaveLength(mode === "after" ? 1 : 0);

      const db = new Db(dbPath);
      try {
        const outbox = new DbOutbox(db);
        const gh = GitHub.withToken("test", fileGitHub(server), { outbox });
        expect(outbox.leftBy("this boot")).toHaveLength(1);
        expect(await gh.replayOutbox()).toMatchObject(
          mode === "after" ? { sent: 0, found: 1 } : { sent: 1, found: 0 },
        );
        // A second start finds nothing left to send.
        expect(await GitHub.withToken("test", fileGitHub(server), { outbox }).replayOutbox()).toMatchObject({
          sent: 0,
          found: 0,
        });
        const comments = readComments(server);
        expect(comments).toHaveLength(1);
        expect(comments[0]?.body).toContain("the card is done");
        expect(outbox.leftBy("this boot")).toEqual([]);
      } finally {
        db.close();
      }
    });

  it("forgets a comment once GitHub took it, and marks it", async () => {
    const server = join(tempDir("outbox"), "github.json");
    const outbox = new MemoryOutbox();
    await GitHub.withToken("test", fileGitHub(server), { outbox }).comment("acme/app", 3, "hello");
    expect(outbox.entries.size).toBe(0);
    expect(readComments(server)[0]?.body).toMatch(/^hello\n\n<!-- boros-outbox:[0-9a-f-]+ -->$/);
  });

  it("never replays a comment the running process is still sending", async () => {
    const server = join(tempDir("outbox"), "github.json");
    const outbox = new MemoryOutbox();
    let release = () => {};
    const gh = GitHub.withToken(
      "test",
      fileGitHub(server, {
        onComment: (store) =>
          new Promise((resolve) => {
            release = () => {
              store();
              resolve(new Response("{}", { status: 201, headers: { "content-type": "application/json" } }));
            };
          }),
      }),
      { outbox },
    );
    const sending = gh.comment("acme/app", 3, "slow");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await gh.replayOutbox()).toMatchObject({ sent: 0, found: 0 });
    release();
    await sending;
    expect(readComments(server)).toHaveLength(1);
  });

  it("keeps an entry it could not replay for the next start", async () => {
    const outbox = new MemoryOutbox();
    outbox.add({
      id: "e1",
      repo: "acme/app",
      number: 3,
      body: "x",
      boot: "old",
      createdAt: new Date().toISOString(),
    });
    const down = GitHub.withToken(
      "test",
      async () => new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 }),
      { outbox },
    );
    const replay = await down.replayOutbox();
    expect(replay.failed).toHaveLength(1);
    expect(outbox.entries.has("e1")).toBe(true);
    expect(outboxMarker("e1")).toBe("<!-- boros-outbox:e1 -->");
  });
});
