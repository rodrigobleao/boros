import type { LoggedEvent } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { setup, stopHeart, until } from "../../test/heart-setup";

afterEach(stopHeart);

type Env = ReturnType<typeof setup>;
const of = <K extends LoggedEvent["kind"]>(env: Env, kind: K) =>
  env.heart.events
    .after(0, 1_000)
    .flatMap((s) => (s.event?.kind === kind ? [s.event as Extract<LoggedEvent, { kind: K }>] : []));
const data = <K extends LoggedEvent["kind"]>(env: Env, kind: K) => of(env, kind).map((e) => e.data);

describe("the heart's system events", () => {
  it("records the start and the stop of the heart with its version, once each", async () => {
    const env = setup({});
    const { version } = await env.heart.build;
    env.heart.start(60_000);
    await until(() => of(env, "heart.started").length > 0);
    await env.heart.recovering;
    env.heart.stop();
    env.heart.stop();
    expect(data(env, "heart.started")).toEqual([{ version }]);
    expect(data(env, "heart.stopped")).toEqual([{ version }]);
  });

  it("records a start before the stop of a heart stopped at once", () => {
    const env = setup({});
    env.heart.start(60_000);
    env.heart.stop();
    const kinds = env.heart.events.after(0, 10).map((s) => s.event?.kind);
    expect(kinds.filter((k) => k?.startsWith("heart."))).toEqual(["heart.started", "heart.stopped"]);
  });

  it("records each change of a project's eat, and no repeat", () => {
    const env = setup({});
    env.heart.economy.setEat("app", "eating", null);
    env.heart.economy.setEat("app", "eating", "something the user typed");
    env.heart.economy.setEat("app", "paused", "bask");
    expect(data(env, "eat.changed")).toEqual([
      { state: "eating", reason: null },
      { state: "paused", reason: "bask" },
    ]);
  });

  it("records a refused quota window once, and its reset", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const env = setup({}, undefined, { now: () => now });
    const refusal = {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 1,
      resetsAt: "2026-01-01T05:00:00.000Z",
      rejected: true,
      source: "turn",
    } as const;
    env.heart.usage.onRateLimit("fake", refusal);
    env.heart.usage.onRateLimit("fake", refusal);
    now = new Date("2026-01-01T05:01:00.000Z");
    env.heart.usage.onRateLimit("fake", {
      ...refusal,
      utilization: 0.01,
      resetsAt: "2026-01-01T10:01:00.000Z",
      rejected: false,
    });
    expect(data(env, "quota.refused")).toEqual([
      { runtime: "fake", window: "session", resetsAt: refusal.resetsAt },
    ]);
    expect(data(env, "quota.reset")).toEqual([{ runtime: "fake", window: "session" }]);
  });

  it("records going offline and coming back", async () => {
    let up = false;
    const env = setup({}, undefined, { connectivity: { probe: async () => up, probeEveryMs: 60_000 } });
    await env.heart.connectivity.check();
    await env.heart.connectivity.check();
    up = true;
    await env.heart.connectivity.check();
    expect(data(env, "connectivity.changed")).toEqual([{ state: "offline" }, { state: "online" }]);
  });

  it("records when GitHub's read budget starts and stops holding cards", async () => {
    const env = setup({});
    let until: Date | null = null;
    env.heart.connectivity.readReserve = () => until;
    await env.heart.tick();
    until = new Date("2026-01-01T01:00:00.000Z");
    await env.heart.tick();
    await env.heart.tick();
    until = null;
    await env.heart.tick();
    expect(data(env, "budget.hold_changed")).toEqual([
      { until: "2026-01-01T01:00:00.000Z" },
      { until: null },
    ]);
  });

  it("records a command with its result and who ran it", async () => {
    const env = setup({});
    await env.heart.command("app", "bask");
    await env.heart.command("app", "bite", "FEAT-999", "head");
    await env.heart.command("app", "resume");
    await expect(env.heart.command(null, "eat")).rejects.toThrow("eat needs a project");
    await expect(env.heart.command("a secret typed by hand", "rattle")).rejects.toThrow();
    expect(of(env, "command.run").map(({ project, actor, data }) => ({ project, actor, ...data }))).toEqual([
      { project: "app", actor: "user", command: "bask", result: "ok" },
      { project: "app", actor: "head", command: "bite", result: "refused" },
      { project: "app", actor: "user", command: "resume", result: "refused" },
      { project: "", actor: "user", command: "eat", result: "failed" },
      { project: "", actor: "user", command: "rattle", result: "failed" },
    ]);
  });

  it("records a user's message by reference, never its text", async () => {
    const env = setup({});
    const head = env.heart.head("app");
    await env.heart.chat(head.id, "my private words");
    const sent = env.heart.sessions.messages(head.id).filter((m) => m.role === "user");
    const recorded = of(env, "user.message");
    expect(recorded.map((e) => e.data)).toEqual([{ message: sent[0]?.id, session: head.id }]);
    expect(recorded[0]).toMatchObject({ project: "app", actor: "user" });
    expect(JSON.stringify(env.heart.events.after(0, 1_000))).not.toContain("my private words");
  });

  it("records a notification by reference and still stores and publishes it", async () => {
    const env = setup({});
    const published: string[] = [];
    env.heart.hub.subscribe("*", (msg) => {
      if (msg.type === "notification") published.push(msg.title);
    });
    await env.heart.notifier.emit("heart.problem", "Something broke", "details", "/p/app/board");
    const [stored] = env.heart.notifier.list();
    expect(stored?.title).toBe("Something broke");
    expect(published).toEqual(["Something broke"]);
    expect(of(env, "notification.created")).toMatchObject([
      { project: "app", data: { notification: stored?.id, event: "heart.problem", level: stored?.level } },
    ]);
  });

  it("refuses data a kind does not take", () => {
    const env = setup({});
    expect(() =>
      env.heart.events.append({
        kind: "command.run",
        project: "app",
        card: null,
        actor: "user",
        data: { command: "eat", result: "ok", reply: "free text" } as never,
      }),
    ).toThrow("invalid command.run event data");
  });
});
