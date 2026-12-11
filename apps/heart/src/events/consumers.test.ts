import { join } from "node:path";
import type { NewEvent } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { type ConsumerDeps, EventConsumers } from "./consumers";
import { EventLog } from "./log";

const event = (version: string): NewEvent => ({
  kind: "heart.started",
  project: "",
  card: null,
  actor: "heart",
  data: { version },
});

const running: Array<{ db: Db; consumers: EventConsumers }> = [];
function stop(): void {
  for (const { db, consumers } of running.splice(0)) {
    consumers.stop();
    db.close();
  }
}
afterEach(stop);

/** One process of the heart on the database `file`: calling it again after stop() is a restart. */
function boot(file = ":memory:", deps: Partial<ConsumerDeps> = {}) {
  const db = new Db(file);
  const log = new EventLog(db);
  const report = vi.fn<(error: Error) => void>();
  const consumers = new EventConsumers({ db, log, report, retryMs: 1, maxRetryMs: 5, ...deps });
  running.push({ db, consumers });
  const seen: string[] = [];
  const record = (e: { data: object }) => {
    seen.push("version" in e.data ? String(e.data.version) : "");
  };
  return { db, log, consumers, report, seen, record };
}

describe("a named consumer", () => {
  it("reads in seq order the events stored before and after it registers", async () => {
    const { log, consumers, seen, record } = boot();
    log.append(event("a"));
    log.append(event("b"));
    consumers.register("timeline", record);
    log.append(event("c"));
    await consumers.idle();
    expect(seen).toEqual(["a", "b", "c"]);
    expect(consumers.cursor("timeline")).toBe(3);
  });

  it("is not run inside the writer's call", async () => {
    const { log, consumers, seen, record } = boot();
    consumers.register("timeline", record);
    await consumers.idle();
    log.append(event("a"));
    expect(seen).toEqual([]);
    await consumers.idle();
    expect(seen).toEqual(["a"]);
  });

  it("resumes after a restart from its cursor without losing or skipping an event", async () => {
    const file = join(tempDir("events"), "state.db");
    const first = boot(file);
    first.consumers.register("timeline", first.record);
    first.log.append(event("a"));
    await first.consumers.idle();
    first.consumers.stop();
    first.log.append(event("b"));
    stop();

    const second = boot(file);
    second.log.append(event("c"));
    second.consumers.register("timeline", second.record);
    await second.consumers.idle();
    expect(first.seen).toEqual(["a"]);
    expect(second.seen).toEqual(["b", "c"]);
  });

  it("gets again an event it was handling when the heart stopped", async () => {
    const file = join(tempDir("events"), "state.db");
    const first = boot(file);
    let release = () => {};
    const handling = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    first.consumers.register("timeline", handling);
    first.log.append(event("a"));
    await vi.waitFor(() => expect(handling).toHaveBeenCalled());
    first.consumers.stop();
    release();
    await first.consumers.idle();
    stop();

    const second = boot(file);
    second.consumers.register("timeline", second.record);
    await second.consumers.idle();
    expect(second.seen).toEqual(["a"]);
  });

  it("is retried on the event it threw on, before any later one", async () => {
    const { log, consumers, seen, record } = boot();
    let failures = 3;
    consumers.register("flaky", (e) => {
      if (failures-- > 0) throw new Error("not yet");
      record(e);
    });
    log.append(event("a"));
    log.append(event("b"));
    await vi.waitFor(() => expect(seen).toEqual(["a", "b"]));
  });

  it("has its failure reported once per event, with the consumer and the event", async () => {
    const { log, consumers, report } = boot();
    const handle = vi.fn(() => {
      throw new Error("boom");
    });
    consumers.register("broken", handle);
    log.append(event("a"));
    await vi.waitFor(() => expect(handle.mock.calls.length).toBeGreaterThan(2));
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]?.[0].message).toBe('event consumer "broken" failed at event 1: boom');
  });

  it("that throws stops neither the other consumers nor the writer", async () => {
    const { log, consumers, seen, record } = boot(":memory:", {
      report: () => {
        throw new Error("the reporter failed too");
      },
    });
    consumers.register("broken", () => Promise.reject(new Error("boom")));
    consumers.register("healthy", record);
    log.append(event("a"));
    expect(() => log.append(event("b"))).not.toThrow();
    await vi.waitFor(() => expect(seen).toEqual(["a", "b"]));
    expect(consumers.cursor("broken")).toBe(0);
  });

  it("passes over an event this release cannot read, and says so", async () => {
    const warn = vi.fn();
    const { db, log, consumers, seen, record } = boot(":memory:", { warn });
    db.run(
      "INSERT INTO events(at, project, card, kind, actor, data) VALUES ('2026', '', NULL, 'new.kind', 'heart', '{}')",
    );
    log.append(event("a"));
    consumers.register("timeline", record);
    await consumers.idle();
    expect(seen).toEqual(["a"]);
    expect(warn).toHaveBeenCalledWith('event consumer "timeline" passed over unreadable event 1');
  });

  it("cannot share its name with another", () => {
    const { consumers, record } = boot();
    consumers.register("timeline", record);
    expect(() => consumers.register("timeline", record)).toThrow("already registered");
  });
});
