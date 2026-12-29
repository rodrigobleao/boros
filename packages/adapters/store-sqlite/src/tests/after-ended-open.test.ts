import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS, PARKS_AS_AFTER_ENDED_ARE_OPEN } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-after-ended-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const BEFORE = MIGRATIONS.indexOf(PARKS_AS_AFTER_ENDED_ARE_OPEN);

const ASKED = { type: "StreamOpened", intent: "Sell books.", after: ["came-after"] };
const STARTED = { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } };
const TAKEN_UP = { type: "StreamResumed" };
const IN_THE_TRUNK = { type: "StreamMerged", commit: "a".repeat(40) };
const parkedFor = (reason: string) => ({ type: "StreamParked", reason, detail: "As the test says." });
const AFTER_ENDED = parkedFor("after_ended");

const LEFT_BY_THE_VERSION_BEFORE: readonly { stream: string; events: readonly object[]; open: 0 | 1 }[] = [
  { stream: "in-the-trunk", events: [ASKED, STARTED, IN_THE_TRUNK], open: 0 },
  { stream: "parked-behind-it", events: [ASKED, AFTER_ENDED], open: 0 },
  { stream: "cancelled-on-top", events: [ASKED, AFTER_ENDED, parkedFor("cancelled")], open: 0 },
  { stream: "taken-up-by-hand", events: [ASKED, AFTER_ENDED, TAKEN_UP], open: 1 },
  { stream: "parked-once-more", events: [ASKED, AFTER_ENDED, TAKEN_UP, AFTER_ENDED], open: 0 },
  {
    stream: "out-of-attempts-since",
    events: [ASKED, AFTER_ENDED, TAKEN_UP, STARTED, parkedFor("attempts_exhausted")],
    open: 0,
  },
  { stream: "above-its-tier", events: [ASKED, STARTED, parkedFor("needs_authorization")], open: 0 },
  { stream: "failed-outside", events: [ASKED, STARTED, parkedFor("effect_failed")], open: 1 },
  { stream: "running", events: [ASKED, STARTED], open: 1 },
];

function writeDatabaseOfVersionBefore(): string {
  const file = join(mkdtempSync(join(folder, "database-")), "boros.db");
  const old = new DatabaseSync(file);
  old.exec(MIGRATIONS.slice(0, BEFORE).join("\n"));
  const event = old.prepare(
    "insert into events (stream, sequence, organization, project, meta, body) values (?, ?, ?, ?, ?, ?)",
  );
  const known = old.prepare("insert into streams (stream, open) values (?, ?)");
  for (const { stream, events, open } of LEFT_BY_THE_VERSION_BEFORE) {
    known.run(stream, open);
    events.forEach((body, index) => {
      event.run(stream, index + 1, "acme", "shop", "{}", JSON.stringify(body));
    });
  }
  old.exec(`pragma user_version = ${BEFORE}`);
  old.close();
  return file;
}

describe("a database of the version that left a stream parked as after_ended to its owner", () => {
  it("opens each stream whose last event is that park, and leaves every other as it was", async () => {
    expect(BEFORE).toBeGreaterThan(0);
    const store = new SqliteStore(writeDatabaseOfVersionBefore());
    const open = await store.transaction((tx) => tx.openStreams());
    store.close();
    expect(open).toEqual([
      "parked-behind-it",
      "taken-up-by-hand",
      "parked-once-more",
      "failed-outside",
      "running",
    ]);
  });
});
