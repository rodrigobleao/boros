import { join } from "node:path";
import type { AiEntry, AiListView, AiPreview, RuntimeId, Settings, UsageSnapshot } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import type { Heart } from "../heart";
import { SettingsStore } from "../settings/store";
import { addableRuntimes } from "./ai-list";
import { createApp } from "./app";

const brain = join(import.meta.dirname, "../../../../brain");

const NOW = new Date("2026-12-03T12:00:00Z");
const unknownWindow = { usedPct: null, resetsAt: null, minutes: null };

function setup(
  opts: { resting?: Record<string, Date>; usage?: Partial<UsageSnapshot>; installed?: RuntimeId[] } = {},
) {
  const dir = tempDir("ai-list-api");
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(dir, "settings.yaml"),
    changelogFile: join(dir, "changelog.jsonl"),
    now: () => NOW,
  });
  const heart = {
    sessions: { cooldowns: { until: (id: string) => opts.resting?.[id] ?? null } },
    usage: {
      get: (runtime: RuntimeId): UsageSnapshot => ({
        runtime,
        session: unknownWindow,
        weekly: unknownWindow,
        source: "unknown",
        at: NOW.toISOString(),
        ...opts.usage,
      }),
    },
  } as unknown as Heart;
  const { app } = createApp({
    heart,
    settings,
    passkeys: {} as never,
    uiDist: join(dir, "no-ui"),
    settingsRepo: dir,
    authDisabled: true,
    installedRuntimes: async () => opts.installed ?? ["claude", "codex"],
    isolated: (r) => r !== "codex",
  });
  const post = (body: unknown) =>
    app.request("/api/ai-list/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { app, settings: settings.get(), post };
}

const entry = (s: Settings, patch: Partial<AiEntry> = {}): AiEntry => ({
  ...(s.ais[0] as AiEntry),
  ...patch,
});

describe("GET /api/ai-list", () => {
  it("returns the entries in the settings' order with their vendor-neutral fields", async () => {
    const t = setup();
    const view = (await (await t.app.request("/api/ai-list")).json()) as AiListView;
    expect(view.entries.map((e) => e.id)).toEqual(t.settings.ais.map((e) => e.id));
    const first = view.entries[0];
    expect(first).toMatchObject({
      id: t.settings.ais[0]?.id,
      authKind: t.settings.ais[0]?.authKind,
      roles: t.settings.ais[0]?.roles,
      riskCeiling: t.settings.ais[0]?.riskCeiling,
      health: { state: "ok" },
      quota: { session: { usedPct: null, resetsAt: null }, weekly: { usedPct: null, resetsAt: null } },
    });
  });

  it("reports the plan's session and weekly windows", async () => {
    const t = setup({
      usage: {
        session: { usedPct: 40, resetsAt: "2026-12-03T15:00:00Z", minutes: 300 },
        weekly: { usedPct: 10, resetsAt: "2026-12-08T00:00:00Z", minutes: null },
      },
    });
    const view = (await (await t.app.request("/api/ai-list")).json()) as AiListView;
    expect(view.entries[0]?.quota).toEqual({
      session: { usedPct: 40, resetsAt: "2026-12-03T15:00:00Z" },
      weekly: { usedPct: 10, resetsAt: "2026-12-08T00:00:00Z" },
    });
  });

  it("shows a resting AI of a used-up plan as rate-limited until its reset", async () => {
    const t = setup();
    const id = t.settings.ais[0]?.id ?? "";
    const until = new Date("2026-12-03T15:00:00Z");
    const limited = setup({
      resting: { [id]: until },
      usage: { session: { usedPct: 100, resetsAt: until.toISOString(), minutes: 300 } },
    });
    const view = (await (await limited.app.request("/api/ai-list")).json()) as AiListView;
    expect(view.entries[0]?.health).toEqual({ state: "rateLimited", until: until.toISOString() });
  });

  it("shows a resting AI whose plan has room as unreachable", async () => {
    const id = setup().settings.ais[0]?.id ?? "";
    const t = setup({ resting: { [id]: new Date("2026-12-03T12:30:00Z") } });
    const view = (await (await t.app.request("/api/ai-list")).json()) as AiListView;
    expect(view.entries[0]?.health).toEqual({ state: "unreachable" });
  });

  it("shows an AI of a runtime that is not installed as such", async () => {
    const t = setup({ installed: [] });
    const view = (await (await t.app.request("/api/ai-list")).json()) as AiListView;
    expect(view.entries.every((e) => e.health.state === "notInstalled")).toBe(true);
    expect(view.addable).toEqual([]);
  });

  it("knows no installed runtime when none is reported", async () => {
    const t = setup();
    const { app } = createApp({
      heart: {
        sessions: { cooldowns: { until: () => null } },
        usage: { get: () => ({ session: unknownWindow, weekly: unknownWindow }) },
      } as unknown as Heart,
      settings: { get: () => t.settings } as never,
      passkeys: {} as never,
      uiDist: "x",
      settingsRepo: "x",
      authDisabled: true,
    });
    const view = (await (await app.request("/api/ai-list")).json()) as AiListView;
    expect(view.addable).toEqual([]);
    expect(view.entries.every((e) => e.health.state === "notInstalled")).toBe(true);
  });

  it("offers only installed runtimes, with their tiers' models and extra ones once each", async () => {
    const t = setup({ installed: ["claude"] });
    const view = (await (await t.app.request("/api/ai-list")).json()) as AiListView;
    expect(view.addable.map((a) => a.runtime)).toEqual(["claude"]);
    const models = view.addable[0]?.models ?? [];
    expect(models).toEqual(addableRuntimes(t.settings, new Set(["claude"]))[0]?.models);
    expect(new Set(models).size).toBe(models.length);
    expect(models).toContain(t.settings.runtimes.claude.tiers.standard);
  });
});

describe("POST /api/ai-list/preview", () => {
  it("gives the first eligible entry and the fallbacks of every role and risk", async () => {
    const t = setup();
    const res = await t.post({ ais: t.settings.ais });
    expect(res.status).toBe(200);
    const preview = (await res.json()) as AiPreview;
    expect(preview.chains).toHaveLength(8 * 3);
    const fang = preview.chains.find((c) => c.role === "fang" && c.risk === "low");
    expect(fang?.chain.length).toBeGreaterThan(0);
    expect(fang?.chain.every((id) => t.settings.ais.some((e) => e.id === id))).toBe(true);
    expect(preview.uncovered).toEqual([]);
  });

  it("explains the roles an entry cannot take", async () => {
    const t = setup();
    const weak = entry(t.settings, {
      id: "weak",
      runtime: "claude",
      roles: ["fang"],
      capabilities: { ...entry(t.settings).capabilities, toolUse: false, sandbox: false },
    });
    const preview = (await (await t.post({ ais: [weak] })).json()) as AiPreview;
    const fang = preview.blocked.find((b) => b.id === "weak" && b.role === "fang");
    expect(fang?.reason).toBe("capability");
    expect(fang?.detail).toContain("tool use");
    expect(preview.blocked.some((b) => b.id === "weak" && b.role === "chew")).toBe(false);
  });

  it("blocks executor roles on a runtime that failed the isolation test", async () => {
    const t = setup();
    const ai = entry(t.settings, { id: "cx", runtime: "codex", roles: ["fang", "chew"] });
    const preview = (await (await t.post({ ais: [ai] })).json()) as AiPreview;
    expect(preview.blocked.filter((b) => b.reason === "isolation").map((b) => b.role)).toEqual([
      "fang",
      "handoff",
    ]);
  });

  it("lists the roles left with no eligible entry and the risks they miss", async () => {
    const t = setup();
    const ai = entry(t.settings, { id: "only", roles: ["fang"], riskCeiling: "medium" });
    const preview = (await (await t.post({ ais: [ai] })).json()) as AiPreview;
    expect(preview.uncovered.find((u) => u.role === "fang")).toEqual({ role: "fang", risks: ["high"] });
    expect(preview.uncovered.find((u) => u.role === "chew")?.risks).toEqual(["low", "medium", "high"]);
    expect(preview.chains.find((c) => c.role === "fang" && c.risk === "high")?.chain).toEqual([]);
  });

  it("answers 400 naming the invalid field", async () => {
    const t = setup();
    const res = await t.post({ ais: [{ ...entry(t.settings), riskCeiling: "extreme" }] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("ais.0.riskCeiling");
  });

  it("answers 400 to a body that is not JSON", async () => {
    const t = setup();
    const res = await t.app.request("/api/ai-list/preview", { method: "POST", body: "nope" });
    expect(res.status).toBe(400);
  });
});
