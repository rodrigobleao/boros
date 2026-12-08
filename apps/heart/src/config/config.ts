import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import YAML from "yaml";
import { z } from "zod";

/**
 * The machine's boros configuration: where the data folder and the projects folder are. Written by `boros install`,
 * read by the heart and every CLI command, so the launchd agent needs no BOROS_* variable.
 */

/** A folder in the config: absolute, or starting with `~/`. */
const Folder = z
  .string()
  .min(1, "must not be empty")
  .refine((p) => isAbsolute(p) || p === "~" || p.startsWith("~/"), {
    message: "must be an absolute path (or start with ~/), not a relative one",
  });

export const BorosConfig = z
  .object({
    /** The data folder: machine-local state (database, worktrees, transcripts). Default ~/.boros. */
    dataDir: Folder.optional(),
    /** The projects folder: projects, boros-settings and boros-prey. Default ~/Dev. */
    devRoot: Folder.optional(),
  })
  .strict();
export type BorosConfig = z.infer<typeof BorosConfig>;

/** Raised for a config file that exists but cannot be used; its message names the file and the problem. */
export class ConfigError extends Error {
  constructor(
    readonly file: string,
    problem: string,
  ) {
    super(`invalid boros config ${file}: ${problem}`);
    this.name = "ConfigError";
  }
}

/** The config file: BOROS_CONFIG when set (tests, unusual setups), else ~/.config/boros/config.yaml. */
export function configFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.BOROS_CONFIG ?? join(homedir(), ".config/boros/config.yaml");
}

/** The config in `file`; an empty config when the file does not exist. Throws ConfigError for anything invalid. */
export function readConfig(file: string): BorosConfig {
  if (!existsSync(file)) return {};
  let raw: unknown;
  try {
    raw = YAML.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new ConfigError(file, `not valid YAML: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (raw === null || raw === undefined) return {};
  const parsed = BorosConfig.safeParse(raw);
  if (!parsed.success)
    throw new ConfigError(
      file,
      parsed.error.issues
        .map((i) => (i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message))
        .join("; "),
    );
  return parsed.data;
}

/** Writes the config atomically, creating its folder. */
export function writeConfig(file: string, config: BorosConfig): void {
  const valid = BorosConfig.parse(config);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(
    tmp,
    `# boros: where its data and your projects live. Written by \`boros install\`; edit it, then restart the heart.\n${YAML.stringify(valid)}`,
  );
  renameSync(tmp, file);
}
