import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CardDetails,
  ROLES,
  RoutingExplanation,
  RoutingPreview,
  type RoutingRow,
  RoutingState,
  type RuntimeId,
  type UsageSnapshot,
} from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import type { Heart } from "../heart";
import { cachedStatus } from "../main";
import type { RuntimeAdapter, RuntimeStatus } from "../runtimes/types";
import { SettingsStore } from "../settings/store";
import type { ModelPerformance } from "../usage-metrics";
import { createApp } from "./app";

const brain = join(import.meta.dirname, "../../../../brain");
const window = { usedPct: 40, resetsAt: null, minutes: 300 };

function setup(
  opts: {
    elevated?: boolean;
    installed?: RuntimeId[];
    codex?: Partial<RuntimeStatus>;
    isolated?: boolean;
    resting?: Record<string, string>;
    measured?: ModelPerformance[];
  } = {},
) {
  const dir = tempDir("routing-api");
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(dir, "settings.yaml"),
    changelogFile: join(dir, "changelog.jsonl"),
  });
  const resting = opts.resting ?? {};
  const usage: UsageSnapshot[] = [
    { runtime: "claude", session: window, weekly: { ...window, usedPct: 10 }, source: "runtime", at: "" },
  ];
  const heart = {
    sessions: {
      cooldowns: { until: (id: string) => (resting[id] ? new Date(resting[id]) : null) },
      restCause: (id: string) => (resting[id] ? "auth" : null),
      modelPerformance: () => opts.measured ?? [],
    },
    usage: { all: () => usage },
    cardDetails: async (_project: string, id: string) =>
      id === "APP-1" ? ({ card: { id, risk: "high", writeScope: [] } } as unknown as CardDetails) : null,
  };
  const installed = opts.installed ?? ["claude", "codex"];
  const status = async () =>
    Object.fromEntries(
      (["claude", "codex", "fake", "acp"] as const).map((r) => [
        r,
        {
          installed: installed.includes(r),
          version: installed.includes(r) ? "1.0" : null,
          detail: "",
          ...(r === "codex" ? opts.codex : {}),
        },
      ]),
    );
  const { app } = createApp({
    heart: heart as unknown as Heart,
    settings,
    passkeys: { valid: () => true, elevated: () => opts.elevated ?? true } as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: dir,
    runtimeStatus: status,
    isolated: (r) => opts.isolated ?? r === "claude",
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await app.request(path, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
    return { status: r.status, body: (await r.json()) as unknown };
  };
  return { call, settings, usage };
}

describe("GET /api/routing", () => {
  it("explains the first unfinished setup step for each runtime", async () => {
    for (const [installed, login, isolated, done, next] of [
      [false, "unknown", false, [false, false, false, false], /install/i],
      [true, "signed_out", false, [true, false, false, false], /sign in/i],
      [true, "chatgpt", false, [true, true, false, false], /doctor/i],
      [true, "chatgpt", true, [true, true, true, false], /enable/i],
    ] as const) {
      const { call } = setup({ codex: { installed, login }, isolated });
      const state = RoutingState.parse((await call("GET", "/api/routing")).body);
      const tool = state.runtimes.find((t) => t.runtime === "codex");
      expect(tool?.setup?.map((step) => step.done)).toEqual(done);
      expect(tool?.nextStep).toMatch(next);
      if (isolated) {
        const ready = state.runtimes.find((t) => t.runtime === "claude");
        expect(ready?.setup?.map((step) => step.done)).toEqual([true, true, true, true]);
        expect(ready?.nextStep).toBeNull();
      }
    }
  });

  it("offers only new reported models and falls back to configured models", async () => {
    const { call } = setup({ codex: { models: { ids: ["default", "new", "new"], source: "reported" } } });
    const state = RoutingState.parse((await call("GET", "/api/routing")).body);
    expect(state.runtimes.find((t) => t.runtime === "codex")).toMatchObject({
      models: ["default", "new"],
      modelsSource: "reported",
    });
    expect(state.addable.filter((a) => a.runtime === "codex").map((a) => a.model)).toEqual(["new"]);
    expect(state.runtimes.find((t) => t.runtime === "claude")).toMatchObject({
      models: expect.arrayContaining(["opus", "fable"]),
      modelsSource: "configured",
    });
  });

  it("labels missing quota as unknown and explains catalogue health", async () => {
    const { call } = setup();
    const state = RoutingState.parse((await call("GET", "/api/routing")).body);
    expect(state.runtimes.find((t) => t.runtime === "codex")).toMatchObject({
      quota: null,
      quotaPlain: "Quota is unknown.",
    });
    expect(state.catalogue.find((c) => c.ai.runtime === "codex")).toMatchObject({
      quota: null,
      plain: expect.stringMatching(/disabled/i),
      action: expect.stringMatching(/enable/i),
    });
  });

  it("treats two expired windows as unknown and preserves a measured zero", async () => {
    const { call, usage } = setup();
    const expired = { ...window, usedPct: null, resetsAt: "2020-01-01T00:00:00.000Z" };
    usage[0] = {
      runtime: "claude",
      session: { ...window, usedPct: 0 },
      weekly: expired,
      source: "runtime",
      at: "",
    };
    usage.push({ runtime: "codex", session: expired, weekly: expired, source: "runtime", at: "" });
    const state = RoutingState.parse((await call("GET", "/api/routing")).body);
    expect(state.runtimes.find((t) => t.runtime === "codex")).toMatchObject({
      quota: null,
      quotaPlain: "Quota is unknown.",
    });
    expect(state.catalogue.find((c) => c.ai.runtime === "codex")?.quota).toBeNull();

    expect(state.runtimes.find((t) => t.runtime === "claude")).toMatchObject({
      quota: { session: { usedPct: 0 }, weekly: { usedPct: null } },
      quotaPlain: "You have used 0% of the session quota.",
    });
  });

  it("returns the measured figures of each AI for the roles whose cells name it", async () => {
    const { settings } = setup();
    const named = settings.get().routing.matrix.fang.default[0];
    const ai = settings.get().ais.find((e) => e.id === named);
    if (!ai) throw new Error("the defaults name no AI for fang");
    const { call } = setup({
      measured: [
        {
          runtime: ai.runtime,
          model: ai.model,
          role: "fang",
          successRate: 0.75,
          costPerMergedCardUsd: 1.5,
          samples: 4,
        },
      ],
    });
    const state = RoutingState.parse((await call("GET", "/api/routing")).body);
    const performance = state.performance ?? [];
    expect(performance.find((p) => p.ai === ai.id && p.role === "fang")).toEqual({
      ai: ai.id,
      runtime: ai.runtime,
      model: ai.model,
      role: "fang",
      successRate: 0.75,
      costPerMergedCardUsd: 1.5,
      samples: 4,
    });
    for (const p of performance) {
      const row = state.matrix[p.role];
      expect([row.default, row.low, row.medium, row.high].flatMap((c) => c ?? [])).toContain(p.ai);
    }
  });

  it("returns the matrix, the catalogue with health and quota, the runtimes and what can be added", async () => {
    const { call } = setup({ resting: { "claude-sonnet": "2099-01-01T00:00:00.000Z" } });
    const r = await call("GET", "/api/routing");
    expect(r.status).toBe(200);
    const state = RoutingState.parse(r.body);
    expect(state.matrix.chew.alternateFamily).toBe(true);
    const sonnet = state.catalogue.find((c) => c.ai.id === "claude-sonnet");
    expect(sonnet?.health).toEqual({ state: "resting", restingUntil: "2099-01-01T00:00:00.000Z" });
    expect(sonnet?.quota?.session.usedPct).toBe(40);
    expect(state.catalogue.find((c) => c.ai.id === "codex")?.health.state).toBe("disabled");
    const claude = state.runtimes.find((t) => t.runtime === "claude");
    expect(claude).toMatchObject({ installed: true, isolated: true, login: "failed" });
    expect(state.runtimes.find((t) => t.runtime === "codex")).toMatchObject({
      installed: true,
      isolated: false,
    });
    expect(state.runtimes.find((t) => t.runtime === "acp")).toMatchObject({
      installed: false,
      login: "unknown",
    });
    expect(new Set(state.addable.map((a) => a.runtime))).toEqual(new Set(["claude", "codex"]));
    expect(state.addable).toContainEqual({ runtime: "claude", model: "fable", authKind: "subscription" });
  });

  it("resolves every cell with the installed runtimes and the isolation predicate it was given", async () => {
    const { call } = setup({ resting: { "claude-sonnet": "2099-01-01T00:00:00.000Z" } });
    const state = RoutingState.parse((await call("GET", "/api/routing")).body);
    const fang = state.cells.find((c) => c.role === "fang" && c.risk === "low");
    // claude-sonnet rests; opencode runs on acp, which is off, not isolated and not installed here.
    expect(fang).toMatchObject({ pick: "claude-sonnet", waits: true });
    expect(fang?.chain[1]?.rules.map((r) => r.rule)).toEqual(["disabled", "isolation", "not_installed"]);
  });
});

describe("POST /api/routing/preview", () => {
  it("resolves a draft without saving it and lists the cells it leaves without a usable AI", async () => {
    const { call, settings } = setup({ installed: ["claude"] });
    const matrix = structuredClone(settings.get().routing.matrix);
    matrix.judge = { ...matrix.judge, high: ["codex"] } as RoutingRow;
    const r = await call("POST", "/api/routing/preview", { matrix });
    const preview = RoutingPreview.parse(r.body);
    expect(preview.unusable).toContainEqual({ role: "judge", risk: "high" });
    expect(settings.get().routing.matrix.judge.high).toBeNull();
  });

  it("refuses a body that is not a matrix", async () => {
    const { call } = setup();
    expect((await call("POST", "/api/routing/preview", { matrix: { judge: 1 } })).status).toBe(400);
  });
});

describe("POST /api/routing/explain", () => {
  it("lists each role's chain at the card's risk with the reason for every skipped link", async () => {
    const { call, settings } = setup();
    settings.update({ runtimes: { codex: { enabled: true } } });
    const r = await call("POST", "/api/routing/explain", { project: "app", card: "APP-1" });
    const explanation = RoutingExplanation.parse(r.body);
    expect(explanation.risk).toBe("high");
    expect(explanation.roles.map((c) => c.role)).toEqual([...ROLES]);
    const handoff = explanation.roles.find((c) => c.role === "handoff");
    expect(handoff?.pick).toBe("claude-sonnet");
    expect(handoff?.chain[0]).toMatchObject({
      ai: "codex",
      state: "skipped",
      rules: [{ rule: "isolation" }],
    });
  });

  it("answers 404 for an unknown card", async () => {
    const { call } = setup();
    expect((await call("POST", "/api/routing/explain", { project: "app", card: "APP-9" })).status).toBe(404);
  });
});

describe("saving the matrix", () => {
  it("asks for Face ID", async () => {
    const { call, settings } = setup({ elevated: false });
    const r = await call("PUT", "/api/settings", { routing: { matrix: settings.get().routing.matrix } });
    expect(r).toMatchObject({ status: 403, body: { elevation: true } });
  });
});

describe("the installed runtimes main.ts passes to the app", () => {
  it("asks each adapter at most once a minute and counts a failing one as not installed", async () => {
    let asked = 0;
    let now = 0;
    const adapter = (status: () => Promise<RuntimeStatus>) => ({ status }) as unknown as RuntimeAdapter;
    const status = cachedStatus(
      {
        claude: adapter(async () => {
          asked++;
          return { installed: true, version: "1", detail: "" };
        }),
        codex: adapter(async () => {
          throw new Error("spawn codex ENOENT");
        }),
        fake: adapter(async () => ({ installed: true, version: null, detail: "" })),
        acp: adapter(async () => ({ installed: false, version: null, detail: "" })),
      },
      () => now,
    );
    expect((await status()).codex?.installed).toBe(false);
    await status();
    expect(asked).toBe(1);
    now = 61_000;
    await status();
    expect(asked).toBe(2);
  });
});

it("rejects a stale matrix save after another tab changes the inherited default", async () => {
  const { call, settings } = setup();
  const { revision } = RoutingState.parse((await call("GET", "/api/routing")).body);
  expect(revision).toBeTruthy();
  const before = settings.get().routing.matrix.chew;
  const patch = { routingRevision: revision, routing: { matrix: { chew: { high: before.default } } } };
  expect((await call("PUT", "/api/settings", patch)).status).toBe(200);
  const changed = settings.get().routing.matrix.chew;
  const alternate = settings.get().ais.find((a) => a.id !== before.default[0]);
  if (!alternate) throw new Error("expected two AIs");
  const fresh = RoutingState.parse((await call("GET", "/api/routing")).body);
  settings.update({ routing: { matrix: { chew: { default: [alternate.id, ...before.default] } } } });
  expect(
    (
      await call("PUT", "/api/settings", {
        routingRevision: fresh.revision,
        routing: { matrix: { chew: { high: null } } },
      })
    ).status,
  ).toBe(409);
  expect(settings.get().routing.matrix.chew.high).toEqual(changed.high);
});
