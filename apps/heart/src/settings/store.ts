import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chainFor, missingCapabilities, ROLES, type Settings, SettingsSchema } from "@boros/shared";
import YAML from "yaml";
import { readDefaults } from "./defaults-loader";
import { migrateRouting, ROW_RISKS } from "./matrix";
import { deepMerge, diffOverride, flatten } from "./merge";
import { migrateOverride, migrateSelfConsumption, migrateStall } from "./migrate";

export interface SettingsChange {
  at: string;
  path: string;
  from: unknown;
  to: unknown;
}

export interface SettingsStoreOptions {
  /** brain/defaults.yaml; a `defaults.d` folder beside it, one file per section, is read instead (ADR 0080). */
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
    // A defaults file of an older shape (the AI list, or a `roles` matrix) is converted like a user's settings.
    this.defaultsCache = SettingsSchema.parse(
      migrateRouting(migrateStall(readDefaults(opts.defaultsFile)), null),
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
   * Apply a partial update. Validates the whole result before writing anything. A patch of an older shape (the AI
   * list's entries with roles, or the `roles` matrix) is converted to the routing matrix (ADR 0056),
   * `cards.stallMinutes` to `supervision.stallMinutes` (HEART-122), and `alwaysFeasting.enabled` to
   * `selfConsumption.mode` (boros#78).
   */
  update(patch: unknown): Settings {
    const next = this.preview(patch);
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

  /**
   * The settings a partial update would give, validated like `update` (the schema and the invariants), without
   * writing anything: throws when the update would be refused (set_setting, HEART-157).
   */
  preview(patch: unknown): Settings {
    const next = SettingsSchema.parse(
      deepMerge(this.current, migrateRouting(migrateStall(migrateSelfConsumption(patch)), this.current)),
    );
    this.assertInvariants(next);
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
    const raw = migrateRouting(
      migrateStall(
        migrateSelfConsumption(migrateOverride(YAML.parse(readFileSync(this.opts.userFile, "utf8")) ?? {})),
      ),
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
      `# Your boros settings: only values that differ from the brain defaults (brain/defaults.d).\n${YAML.stringify(override)}`,
    );
  }

  private assertInvariants(s: Settings): void {
    // Every chain names AIs of the catalogue, and every role has, at every risk, an AI on an enabled runtime with
    // what the role needs. Whether that AI is installed, isolated or awake is for the Settings page to warn about.
    const byId = new Map(s.ais.map((e) => [e.id, e]));
    for (const role of ROLES) {
      const row = s.routing.matrix[role];
      for (const risk of ROW_RISKS) {
        const { chain } = chainFor(row, risk);
        const where = `role "${role}"${risk ? ` at ${risk} risk` : ""}`;
        const unknown = chain.find((id) => !byId.has(id));
        if (unknown !== undefined)
          throw new Error(`${where} names an AI that is not in the list: "${unknown}"`);
        const playable = chain.some((id) => {
          const e = byId.get(id);
          return (
            e !== undefined && s.runtimes[e.runtime].enabled && missingCapabilities(e, role).length === 0
          );
        });
        if (!playable)
          throw new Error(`${where} has no AI on an enabled runtime with the capabilities it needs`);
      }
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
