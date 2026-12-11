import { join } from "node:path";
import { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { SettingsStore } from "../settings/store";
import { InterviewQueue } from "./queue";

const brain = join(import.meta.dirname, "../../../../brain");

const card = (id: string): Card =>
  Card.parse({
    id,
    title: id,
    project: "app",
    repo: "web",
    type: "feat",
    risk: "low",
    status: "backlog",
    backlog: "near-term",
    version: "v1",
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: [],
    tokenBudget: 1000,
    acceptance: [],
    createdAt: "2026-01-01T00:00:00Z",
  });

/** A lick all over one card whose interview is open in chat `s-APP-1`; `reports` is what it told the heart. */
async function openInterview() {
  const root = tempDir("interview-queue");
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(root, "settings.yaml"),
    changelogFile: join(root, "changelog.jsonl"),
  });
  const reports: Array<[string, "user" | "quota"]> = [];
  const queue = new InterviewQueue({
    db: new Db(":memory:"),
    settings: () => settings.get(),
    windowPct: () => null,
    cards: async () => [card("APP-1")],
    hasOpenChat: () => false,
    open: async (_project, c) => ({ sessionId: `s-${c.id}`, created: true }),
    archive: () => {},
    setMode: () => {},
    publish: () => {},
    report: (sessionId, wait) => reports.push([sessionId, wait]),
    warn: () => {},
    now: () => new Date("2026-12-10T10:00:00Z"),
  });
  await queue.start("app", "near-term");
  await queue.idle();
  return { queue, reports };
}

describe("interview queue waits (HEART-123)", () => {
  it("reports an interview waiting for a question only the user answers as waiting for the user", async () => {
    const { queue, reports } = await openInterview();
    queue.waiting("s-APP-1");
    expect(reports).toEqual([["s-APP-1", "user"]]);
    expect(queue.view("app")?.entries[0]?.state).toBe("waiting");
  });

  it("reports an interview paused for a used-up quota as waiting for the quota", async () => {
    const { queue, reports } = await openInterview();
    const paused = queue.pause("s-APP-1", {
      runtime: "fake",
      window: "session",
      retryAt: "2026-12-10T11:00:00Z",
      since: "2026-12-10T10:00:00Z",
      message: "lick APP-1",
    });
    expect(paused).toBe(true);
    expect(reports).toEqual([["s-APP-1", "quota"]]);
  });

  it("reports nothing for a chat that is not an interview of lick all", async () => {
    const { queue, reports } = await openInterview();
    queue.waiting("another-chat");
    queue.pause("another-chat", {
      runtime: "fake",
      window: "session",
      retryAt: "2026-12-10T11:00:00Z",
      since: "2026-12-10T10:00:00Z",
      message: "hello",
    });
    expect(reports).toEqual([]);
  });
});
