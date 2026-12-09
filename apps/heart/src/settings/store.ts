import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { missingCapabilities, ROLES, type Settings, SettingsSchema } from "@boros/shared";
import YAML from "yaml";
import { migrateRoles } from "./ai-list";
import { deepMerge, diffOverride, flatten } from "./merge";
import { migrateOverride } from "./migrate";

export interface SettingsChange {
  at: string;
  path: string;
  from: unknown;
  to: unknown;
}

export interface SettingsStoreOptions {
  defaultsFile: string;
  /** boros-settings/settings.yaml */
  userFile: string;
  /** boros-settings/changelog.jsonl */
  changelogFile: string;
  now?: () => Date;
  onChange?: (changes: SettingsChange[]) => void;
}

/**
 * Settings = brain defaults (versioned with boros) + the user's overrides (boros-settings repo).
 * Only the difference from the defaults is persisted, so upgrading boros never overwrites a choice
 * and every value can be reset to its default.
 */
export class SettingsStore {
  private defaultsCache: Settings;
  private current: Settings;

  constructor(private readonly opts: SettingsStoreOptions) {
    // A defaults file of the old shape (a `roles` matrix) is converted to the AI list like a user's settings.
    this.defaultsCache = SettingsSchema.parse(
      migrateRoles(YAML.parse(readFileSync(opts.defaultsFile, "utf8")), null),
    );
    this.current = this.load();
  }

  get(): Settings {
    return this.current;
  }

  defaults(): Settings {
    return this.defaultsCache;
  }

  /** Values that differ from the defaults, as dotted paths. */
  overrides(): Record<string, unknown> {
    return flatten(diffOverride(this.defaultsCache, this.current) ?? {});
  }

  /**
   * Apply a partial update. Validates the whole result before writing anything. A patch of the old `roles` matrix
   * replaces those roles' entries in the AI list.
   */
  update(patch: unknown): Settings {
    const next = SettingsSchema.parse(deepMerge(this.current, migrateRoles(patch, this.current)));
    this.assertInvariants(next);
    const before = flatten(this.current);
    const after = flatten(next);
    const at = (this.opts.now ?? (() => new Date()))().toISOString();
    const changes: SettingsChange[] = Object.keys({ ...before, ...after })
      .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
      .map((path) => ({ at, path, from: before[path], to: after[path] }));
    if (changes.length === 0) return this.current;

    this.current = next;
    this.persist();
    mkdirSync(dirname(this.opts.changelogFile), { recursive: true });
    appendFileSync(this.opts.changelogFile, changes.map((c) => `${JSON.stringify(c)}\n`).join(""));
    this.opts.onChange?.(changes);
    return next;
  }

  /** Reset one dotted path (e.g. "feast.stopAtUsage") to its default. */
  reset(path: string): Settings {
    const parts = path.split(".");
    let value: unknown = this.defaultsCache;
    for (const p of parts) value = (value as Record<string, unknown>)?.[p];
    const patch = parts.reduceRight<unknown>((acc, p) => ({ [p]: acc }), value);
    return this.update(patch);
  }

  private load(): Settings {
    if (!existsSync(this.opts.userFile)) return this.defaultsCache;
    const raw = migrateRoles(
      migrateOverride(YAML.parse(readFileSync(this.opts.userFile, "utf8")) ?? {}),
      this.defaultsCache,
    );
    const merged = SettingsSchema.parse(deepMerge(this.defaultsCache, raw));
    this.assertInvariants(merged);
    return merged;
  }

  private persist(): void {
    const override = diffOverride(this.defaultsCache, this.current) ?? {};
    mkdirSync(dirname(this.opts.userFile), { recursive: true });
    writeFileSync(
      this.opts.userFile,
      `# Your boros settings: only values that differ from brain/defaults.yaml.\n${YAML.stringify(override)}`,
    );
  }

  private assertInvariants(s: Settings): void {
    // Every role must have an AI for every risk: one on an enabled runtime, with what the role needs, up to high.
    for (const role of ROLES) {
      const playable = s.ais.some(
        (e) =>
          e.roles.includes(role) &&
          e.riskCeiling === "high" &&
          s.runtimes[e.runtime].enabled &&
          missingCapabilities(e, role).length === 0,
      );
      if (!playable)
        throw new Error(
          `role "${role}" has no AI on an enabled runtime with the capabilities it needs and a high risk ceiling`,
        );
    }
    const shareSum = Object.values(s.feast.shares).reduce((a, b) => a + b, 0);
    if (Object.keys(s.feast.shares).length > 0 && Math.round(shareSum) !== 100) {
      throw new Error(`feast shares must sum to 100 (got ${shareSum})`);
    }
  }
}

export function settingsPaths(settingsRepo: string, brainDir: string) {
  return {
    defaultsFile: join(brainDir, "defaults.yaml"),
    userFile: join(settingsRepo, "settings.yaml"),
    changelogFile: join(settingsRepo, "changelog.jsonl"),
  };
}
