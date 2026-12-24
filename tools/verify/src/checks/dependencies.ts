import { parse, parseAllDocuments } from "yaml";
import { z } from "zod";
import type { Finding } from "../finding.ts";

export const WORKSPACE_PATH = "pnpm-workspace.yaml";
export const LOCK_PATH = "pnpm-lock.yaml";
export const MANIFEST_NAME = "package.json";

export const MINIMUM_RELEASE_AGE_MINUTES = 1440;

export type TextFile = Readonly<{ path: string; text: string }>;

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const VERSION_OF_A_PACKAGE_OF_THIS_REPOSITORY = "workspace:*";
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

const SETTINGS_OF_WHERE_PACKAGES_COME_FROM =
  /(?:^|\/)(?:\.npmrc|\.yarnrc|\.yarnrc\.yml|\.pnpmfile\.c?js|\.pnpmfile\.mjs)$/;
const WORKSPACE_KEYS_OF_WHERE_PACKAGES_COME_FROM = [
  "registry",
  "registries",
  "namedRegistries",
  "registryRoutes",
  "pnpmfile",
  "globalPnpmfile",
];
const REGISTRY_OF_A_SCOPE = /:registry$/;
const INTEGRITY_ONLY = ["integrity"];

const VersionsSchema = z.record(z.string(), z.unknown());
const ManifestSchema = z.record(z.string(), z.unknown());

const WorkspaceSchema = z.looseObject({
  minimumReleaseAge: z.number().optional(),
  allowBuilds: z.record(z.string(), z.unknown()).optional(),
  dangerouslyAllowAllBuilds: z.unknown().optional(),
  overrides: VersionsSchema.optional(),
});

const LockSchema = z.object({
  packages: z.record(z.string(), z.object({ resolution: z.record(z.string(), z.unknown()) })).optional(),
});

function dependencyFinding(where: string, rule: string, problem: string, fix: string): Finding {
  return { rule, where, problem, fix };
}

function inexactVersionFindings(where: string, versions: Readonly<Record<string, unknown>>): Finding[] {
  return Object.entries(versions)
    .filter(([, version]) => version !== VERSION_OF_A_PACKAGE_OF_THIS_REPOSITORY)
    .filter(([, version]) => !EXACT_VERSION.test(String(version)))
    .map(([name, version]) =>
      dependencyFinding(
        where,
        "boros/dependencies-exact",
        `\`${name}\` is asked for as \`${String(version)}\`.`,
        `Write the exact version, as \`1.2.3\`, or \`${VERSION_OF_A_PACKAGE_OF_THIS_REPOSITORY}\` for a package of this repository: the lock then says the same as the manifest, and nothing newer comes in by itself.`,
      ),
    );
}

function unreadableFinding(where: string, error: unknown): Finding {
  return dependencyFinding(
    where,
    "boros/dependencies-unreadable",
    `The check cannot read the file: ${String(error)}`,
    "Write it as the package manager documents it.",
  );
}

function documentOfJson(text: string): { document: unknown } | { error: unknown } {
  try {
    return { document: JSON.parse(text) };
  } catch (error) {
    return { error };
  }
}

function documentOfYaml(text: string): { document: unknown } | { error: unknown } {
  try {
    return { document: parse(text) };
  } catch (error) {
    return { error };
  }
}

export function manifestFindings(manifest: TextFile): Finding[] {
  const parsed = documentOfJson(manifest.text);
  if ("error" in parsed) return [unreadableFinding(manifest.path, parsed.error)];
  const read = ManifestSchema.safeParse(parsed.document);
  if (!read.success) return [unreadableFinding(manifest.path, read.error.message)];
  return DEPENDENCY_FIELDS.flatMap((field) => {
    const versions = VersionsSchema.safeParse(read.data[field]);
    return versions.success ? inexactVersionFindings(manifest.path, versions.data) : [];
  });
}

export function settingsFileFindings(paths: readonly string[]): Finding[] {
  return paths
    .filter((path) => SETTINGS_OF_WHERE_PACKAGES_COME_FROM.test(path))
    .map((path) =>
      dependencyFinding(
        path,
        "boros/dependencies-source",
        "This file changes where packages come from, or what runs when they are installed.",
        `Take it away: this repository takes every package from the registry, with the settings in ${WORKSPACE_PATH}, where a person reads them.`,
      ),
    );
}

function sourceKeyFindings(workspace: Readonly<Record<string, unknown>>): Finding[] {
  return Object.keys(workspace)
    .filter(
      (key) => WORKSPACE_KEYS_OF_WHERE_PACKAGES_COME_FROM.includes(key) || REGISTRY_OF_A_SCOPE.test(key),
    )
    .map((key) =>
      dependencyFinding(
        WORKSPACE_PATH,
        "boros/dependencies-source",
        `\`${key}\` changes where packages come from.`,
        "Take it away: this repository takes every package from the registry that the package manager knows.",
      ),
    );
}

const RELEASE_AGE_FIX = `Write \`minimumReleaseAge: ${MINIMUM_RELEASE_AGE_MINUTES}\` or more: a release that came out today may be withdrawn tomorrow, for a reason. One that must come in sooner is named in \`minimumReleaseAgeExclude\`.`;

function releaseAgeFindings(minimumReleaseAge: number | undefined): Finding[] {
  if (minimumReleaseAge === undefined) {
    const problem = "The file does not say how old a release must be before it is installed.";
    return [dependencyFinding(WORKSPACE_PATH, "boros/dependencies-release-age", problem, RELEASE_AGE_FIX)];
  }
  if (minimumReleaseAge >= MINIMUM_RELEASE_AGE_MINUTES) return [];
  const problem = `The file lets a release in at ${minimumReleaseAge} minutes old.`;
  return [dependencyFinding(WORKSPACE_PATH, "boros/dependencies-release-age", problem, RELEASE_AGE_FIX)];
}

function buildFindings(workspace: z.infer<typeof WorkspaceSchema>): Finding[] {
  const findings: Finding[] = [];
  if (workspace.allowBuilds === undefined) {
    findings.push(
      dependencyFinding(
        WORKSPACE_PATH,
        "boros/dependencies-scripts",
        "The file does not list the packages that may run a script when they are installed.",
        "Write `allowBuilds:`, with `{}` when none may: what a later package manager does by default is not a decision of this repository.",
      ),
    );
  }
  if (workspace.dangerouslyAllowAllBuilds !== undefined && workspace.dangerouslyAllowAllBuilds !== false) {
    findings.push(
      dependencyFinding(
        WORKSPACE_PATH,
        "boros/dependencies-scripts",
        "`dangerouslyAllowAllBuilds` lets every package run a script when it is installed.",
        "Take it away, and name under `allowBuilds` each package that may.",
      ),
    );
  }
  return findings;
}

export function workspaceFindings(text: string | undefined): Finding[] {
  if (text === undefined) {
    return [
      dependencyFinding(
        WORKSPACE_PATH,
        "boros/dependencies-settings",
        "The repository has no settings of the package manager.",
        `Write ${WORKSPACE_PATH} with \`minimumReleaseAge\` and \`allowBuilds\`.`,
      ),
    ];
  }
  const parsed = documentOfYaml(text);
  if ("error" in parsed) return [unreadableFinding(WORKSPACE_PATH, parsed.error)];
  const workspace = WorkspaceSchema.safeParse(parsed.document);
  if (!workspace.success) return [unreadableFinding(WORKSPACE_PATH, workspace.error.message)];
  return [
    ...sourceKeyFindings(workspace.data),
    ...releaseAgeFindings(workspace.data.minimumReleaseAge),
    ...buildFindings(workspace.data),
    ...inexactVersionFindings(WORKSPACE_PATH, workspace.data.overrides ?? {}),
  ];
}

function isFromTheRegistry(resolution: Readonly<Record<string, unknown>>): boolean {
  const keys = Object.keys(resolution);
  return keys.length === INTEGRITY_ONLY.length && keys.every((key) => INTEGRITY_ONLY.includes(key));
}

export function lockFindings(text: string | undefined): Finding[] {
  if (text === undefined) return [];
  return parseAllDocuments(text).flatMap((document) => {
    if (document.errors.length > 0) return [unreadableFinding(LOCK_PATH, document.errors[0])];
    const lock = LockSchema.safeParse(document.toJS());
    if (!lock.success) return [unreadableFinding(LOCK_PATH, lock.error.message)];
    return Object.entries(lock.data.packages ?? {})
      .filter(([, entry]) => !isFromTheRegistry(entry.resolution))
      .map(([name]) =>
        dependencyFinding(
          LOCK_PATH,
          "boros/dependencies-registry",
          `\`${name}\` does not come from the registry.`,
          "Ask for it from the registry, by an exact version: a tarball, a folder or a repository of git is not held to the integrity that the registry publishes.",
        ),
      );
  });
}
