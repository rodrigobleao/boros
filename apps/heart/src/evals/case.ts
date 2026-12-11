import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Risk } from "@boros/shared";
import YAML from "yaml";
import { z } from "zod";

/** A repository-relative path: no absolute path, no `..`, no backslash or control character. */
const RelativePath = z
  .string()
  .trim()
  .min(1)
  .refine(
    (p) => !p.startsWith("/") && !/[\\\p{Cc}]/u.test(p) && p.split("/").every((s) => s !== ".." && s !== ""),
    "a path relative to the repository, without .. or empty parts",
  );

/** A card id, or `problem-<card id>` for a case made from a failure of boros itself. */
const CASE_ID = /^(problem-)?[A-Z][A-Z0-9]*-\d+$/;

/**
 * A golden case (ADR 0034): a merged card frozen at its base commit, with the hidden tests taken from its real merge
 * and the files that merge changed. Stored as `cases/<id>/case.yaml` in the eval suite's repository.
 */
export const EvalCase = z.object({
  id: z.string().regex(CASE_ID, "a card id such as HEART-30"),
  /** The project's slug: the fang's package caches and its sandbox are the project's. */
  project: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "a project slug"),
  /** The local git repository the card was merged into (`~` allowed). */
  repo: z.string().trim().min(1),
  /** The commit the card started from: the attempt's checkout holds nothing after it. */
  base: z.string().regex(/^[0-9a-f]{40}$/, "a full 40-character commit sha"),
  title: z.string().trim().min(1),
  description: z.string().default(""),
  acceptance: z.array(z.string().trim().min(1)).min(1),
  /** Tests from the real merge, copied into the worktree only after the fang ends. */
  hiddenTests: z.array(z.object({ path: RelativePath, content: z.string() })).min(1),
  /** Glob patterns of the files the attempt may change (the real merge's files). */
  expectedFiles: z.array(z.string().trim().min(1)).min(1),
  /** Never run in tuning runs. */
  holdout: z.boolean().default(false),
  /** Part of the smoke subset that runs before the full suite. */
  smoke: z.boolean().default(false),
  /** The card's write scope as the fang sees it; the expected files when absent. */
  writeScope: z.array(z.string().trim().min(1)).min(1).optional(),
  risk: Risk.default("medium"),
  /** The project's checks for this case, instead of the evals.checks setting. */
  checks: z.string().trim().min(1).optional(),
});
export type EvalCase = z.infer<typeof EvalCase>;

/** A case folder that does not match the schema: names the case and the field. */
export class EvalCaseError extends Error {
  constructor(
    readonly caseId: string,
    readonly field: string,
    problem: string,
  ) {
    super(`eval case ${caseId}: ${field}: ${problem}`);
    this.name = "EvalCaseError";
  }
}

export const CASE_FILE = "case.yaml";

/** Folder of the cases inside the eval suite's repository. */
export function casesIn(evalsDir: string): string {
  return join(evalsDir, "cases");
}

/** Read and validate one case folder (`cases/<id>`); the folder's name must be the case's id. */
export function loadCase(caseDir: string, folder: string): EvalCase {
  const file = join(caseDir, CASE_FILE);
  if (!existsSync(file)) throw new EvalCaseError(folder, CASE_FILE, "is missing");
  let raw: unknown;
  try {
    raw = YAML.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new EvalCaseError(folder, CASE_FILE, `is not valid YAML (${e instanceof Error ? e.message : e})`);
  }
  const parsed = EvalCase.safeParse(raw ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue && issue.path.length > 0 ? issue.path.join(".") : "(case)";
    throw new EvalCaseError(folder, field, issue?.message ?? "does not match the schema");
  }
  if (parsed.data.id !== folder)
    throw new EvalCaseError(folder, "id", `must be the folder's name (got ${parsed.data.id})`);
  return parsed.data;
}

/** Every case of the suite, ordered by id. Fails on the first case that does not match the schema. */
export function loadCases(evalsDir: string): EvalCase[] {
  const dir = casesIn(evalsDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort()
    .map((name) => loadCase(join(dir, name), name));
}

/** Which cases a run takes. */
export type EvalSelection = { kind: "smoke" } | { kind: "full" } | { kind: "case"; id: string };

/** The cases of a selection; a tuning run skips the hold-out cases. */
export function selectCases(cases: EvalCase[], selection: EvalSelection, tuning: boolean): EvalCase[] {
  if (selection.kind === "case" && !cases.some((c) => c.id === selection.id))
    throw new Error(`no eval case ${selection.id}`);
  const picked =
    selection.kind === "full"
      ? cases
      : selection.kind === "smoke"
        ? cases.filter((c) => c.smoke)
        : cases.filter((c) => c.id === selection.id);
  return tuning ? picked.filter((c) => !c.holdout) : picked;
}
