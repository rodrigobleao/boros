import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AiEntry,
  EXECUTOR_ROLES,
  type LegacyAiEntry,
  missingCapabilities,
  RISK_LEVELS,
  type Risk,
  ROLES,
  type Role,
  type RuntimeId,
  type Settings,
  supportsEffort,
  withinCeiling,
} from "@boros/shared";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { tempDir } from "../../test/temp";
import { resolveCell, resolveRole } from "../routing/resolve";
import { NEW_ROLES } from "./matrix";
import { SettingsStore } from "./store";

const brain = join(import.meta.dirname, "../../../../brain");
const oldList = (
  YAML.parse(readFileSync(join(import.meta.dirname, "ai-list-defaults.yaml"), "utf8")) as {
    ais: LegacyAiEntry[];
  }
).ais;

/** A store over today's defaults whose user file is the given YAML (an old settings file). */
function storeWith(user: unknown) {
  const dir = tempDir("settings");
  writeFileSync(join(dir, "settings.yaml"), YAML.stringify(user));
  return new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(dir, "settings.yaml"),
    changelogFile: join(dir, "changelog.jsonl"),
  });
}

interface World {
  runtimes: Settings["runtimes"];
  isolated: (r: RuntimeId) => boolean;
  /** `runtime|model` of the AIs resting: an availability failure rests every entry of the same model. */
  resting: Set<string>;
  avoidFamily: string | null;
}

const group = (e: Pick<AiEntry, "runtime" | "model">) => `${e.runtime}|${e.model}`;

/** The AI list's resolution (ADR 0031) as it was before the matrix: the reference the migration must agree with. */
function listResolve(list: LegacyAiEntry[], role: Role, risk: Risk | null, w: World) {
  const executor = EXECUTOR_ROLES.includes(role);
  const eligible = list.filter(
    (e) =>
      e.roles.includes(role) &&
      withinCeiling(e.riskCeiling, risk) &&
      missingCapabilities(e, role).length === 0 &&
      w.runtimes[e.runtime].enabled &&
      (!executor || w.isolated(e.runtime)),
  );
  const awake = eligible.filter((e) => !w.resting.has(group(e)));
  const pool = awake.length > 0 ? awake : eligible;
  const avoid = w.avoidFamily;
  const e = (avoid !== null ? pool.find((x) => x.family !== avoid) : undefined) ?? pool[0];
  if (!e) return null;
  return {
    runtime: e.runtime,
    model: e.model,
    effort: e.effort && supportsEffort(e.runtime) ? e.effort : null,
  };
}

function matrixResolve(s: Settings, role: Role, risk: Risk | null, w: World) {
  try {
    const r = resolveRole(s, role, risk, {
      isolated: w.isolated,
      cooling: (e) => w.resting.has(group(e)),
      avoidFamily: w.avoidFamily,
    });
    return { runtime: r.runtime, model: r.model, effort: r.effort };
  } catch {
    return null;
  }
}

/** Every subset of a list. */
function subsets<T>(items: T[]): T[][] {
  const all: T[][] = [[]];
  for (const x of items) for (const s of all.splice(0)) all.push(s, [...s, x]);
  return all;
}

/**
 * Every role × risk (and no risk) × resting combination, with Codex and ACP on or off and isolated or not, and a
 * review of each family's work: the matrix resolves to the same runtime, model and effort as the list did. The list
 * avoided the author's family for any role it was asked to; only reviews (chew) ever ask, so only chew is compared
 * with an author.
 */
/** A default cell that deliberately no longer matches the list (HEART-171: low-risk reviews go to sonnet). */
const changedSince = (role: Role, risk: Risk | null) => role === "chew" && risk === "low";

function expectSameAsList(
  s: SettingsStore,
  list: LegacyAiEntry[],
  /** Cells the comparison leaves out: their own test pins them. */
  skip: (role: Role, risk: Risk | null) => boolean = () => false,
) {
  const groups = [...new Set(list.map(group))];
  const families = [null, ...new Set(list.map((e) => e.family))];
  // A role added after the list (HEART-112) has no answer of the list to agree with: the next tests cover it.
  const roles = ROLES.filter((r) => !NEW_ROLES.includes(r) || list.some((e) => e.roles.includes(r)));
  let compared = 0;
  for (const codex of [false, true])
    for (const acp of [false, true]) {
      s.update({ runtimes: { codex: { enabled: codex }, acp: { enabled: acp } } });
      const settings = s.get();
      for (const isolatedOthers of [false, true]) {
        const isolated = (r: RuntimeId) => r === "claude" || r === "fake" || isolatedOthers;
        for (const resting of subsets(groups))
          for (const role of roles)
            for (const risk of [null, ...RISK_LEVELS])
              for (const avoidFamily of role === "chew" ? families : [null]) {
                if (skip(role, risk)) continue;
                const w: World = {
                  runtimes: settings.runtimes,
                  isolated,
                  resting: new Set(resting),
                  avoidFamily,
                };
                const want = listResolve(list, role, risk, w);
                const got = matrixResolve(settings, role, risk, w);
                if (JSON.stringify(got) !== JSON.stringify(want))
                  expect({ role, risk, codex, acp, isolatedOthers, resting, avoidFamily, got }).toEqual({
                    role,
                    risk,
                    codex,
                    acp,
                    isolatedOthers,
                    resting,
                    avoidFamily,
                    got: want,
                  });
                compared++;
              }
      }
    }
  expect(compared).toBeGreaterThan(1000);
}

describe("migrating the AI list to the routing matrix (ADR 0056)", () => {
  it("keeps the original default choices and appends Codex for roles that lacked it", () => {
    const codex = oldList.find((e) => e.id === "codex");
    if (!codex) throw new Error("missing Codex fixture");
    const fallback: LegacyAiEntry = {
      ...codex,
      roles: ["head", "interview", "planning", "fang", "mechanical", "judge", "scope"],
    };
    expectSameAsList(storeWith({}), [...oldList, fallback], changedSince);
  });

  it("routes low-risk reviews to sonnet by default, unlike the AI list (HEART-171)", () => {
    const s = storeWith({});
    expect(resolveRole(s.get(), "chew", "low").ai).toBe("claude-sonnet");
    expect(resolveRole(s.get(), "chew", "medium").ai).toBe("claude-opus");
  });

  it("loads an old settings file of the AI list and resolves every role, risk and resting AI the same", () => {
    expectSameAsList(storeWith({ ais: oldList }), oldList);
  });

  it("converts a list with low ceilings, efforts and roles in an unusual order the same way", () => {
    const [opus, codex, , sonnet, haiku] = oldList as [
      LegacyAiEntry,
      LegacyAiEntry,
      LegacyAiEntry,
      LegacyAiEntry,
      LegacyAiEntry,
    ];
    const list: LegacyAiEntry[] = [
      { ...haiku, id: "haiku-low", roles: ["fang", "chew", "judge"], riskCeiling: "low" },
      { ...codex, roles: ["fang", "chew", "head", "handoff"], riskCeiling: "medium" },
      { ...opus, id: "fable", model: "fable", effort: "max", roles: ["chew", "fang"], riskCeiling: "high" },
      { ...sonnet, roles: [...ROLES], riskCeiling: "high" },
      { ...opus, id: "opus-x", roles: ["judge", "head"], riskCeiling: "high", effort: "low" },
    ];
    expectSameAsList(storeWith({ ais: list }), list);
  });

  it("sets a cell only where its chain differs from the row default", () => {
    const s = storeWith({ ais: oldList });
    const chew = s.get().routing.matrix.chew;
    expect(chew).toMatchObject({ low: null, medium: null, alternateFamily: true });
    expect(chew.high).toEqual(["codex", "claude-opus"]);
    expect(s.get().routing.matrix.judge).toMatchObject({ default: ["claude-opus"], high: null });
    expect(s.get().ais.every((e) => !("roles" in e) && !("riskCeiling" in e))).toBe(true);
  });

  it("still loads a settings file of the older roles matrix", () => {
    const s = storeWith({ roles: { judge: [{ runtime: "claude", tier: "standard" }] } });
    expect(resolveCell(s.get(), "judge", "high")).toMatchObject({ source: "row" });
    expect(resolveRole(s.get(), "judge", "high").model).toBe("sonnet");
    expect(resolveRole(s.get(), "chew", "high").model).toBe("opus");
  });
});

describe("the rescue role (HEART-112)", () => {
  it("defaults to fable, then opus, then Codex", () => {
    const s = storeWith({});
    expect(s.get().routing.matrix.rescue).toMatchObject({
      default: ["claude-fable", "claude-opus", "codex"],
    });
    expect(s.get().ais.find((e) => e.id === "claude-fable")).toMatchObject({
      runtime: "claude",
      model: "fable",
    });
    expect(resolveRole(s.get(), "rescue", "high").ai).toBe("claude-fable");
  });

  it("gives an old settings file of the AI list the default rescue row and its AIs", () => {
    const s = storeWith({ ais: oldList });
    expect(s.get().routing.matrix.rescue?.default).toEqual(["claude-fable", "claude-opus", "codex"]);
    expect(s.get().ais.map((e) => e.id)).toContain("claude-fable");
    expect(resolveRole(s.get(), "rescue", "medium").model).toBe("fable");
  });

  it("gives a settings file with its own AI list of today's shape the rescue AIs it lacks", () => {
    const defaults = storeWith({})
      .get()
      .ais.filter((e) => e.id !== "claude-fable");
    const s = storeWith({ ais: defaults });
    expect(s.get().ais.map((e) => e.id)).toEqual([...defaults.map((e) => e.id), "claude-fable"]);
    expect(resolveRole(s.get(), "rescue", "low").ai).toBe("claude-fable");
  });

  it("keeps a rescue row the file sets itself and adds nothing for it", () => {
    const defaults = storeWith({})
      .get()
      .ais.filter((e) => e.id !== "claude-fable");
    const s = storeWith({
      ais: defaults,
      routing: {
        matrix: {
          rescue: { default: ["claude-opus"], low: null, medium: null, high: null, alternateFamily: false },
        },
      },
    });
    expect(s.get().ais.map((e) => e.id)).not.toContain("claude-fable");
    expect(resolveRole(s.get(), "rescue", "high").ai).toBe("claude-opus");
  });

  it("lets the user reorder the rescue chain", () => {
    const s = storeWith({});
    s.update({ routing: { matrix: { rescue: { default: ["claude-opus", "claude-fable"] } } } });
    expect(resolveRole(s.get(), "rescue", "high").ai).toBe("claude-opus");
  });
});
