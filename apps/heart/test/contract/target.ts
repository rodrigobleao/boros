/**
 * Where the GitHub contract suite runs (HEART-154): a sandbox repository and its board, reached with a token from the
 * environment, never in unit tests. Without its secret the suite is skipped and says why.
 */

/** The secret: a token with the `repo` and `project` scopes on the sandbox and on the repository that gets FIX cards. */
export const TOKEN_VAR = "BOROS_CONTRACT_TOKEN";
/** The sandbox repository (`owner/name`); its board is `boros: contract`, created on the first run. */
export const REPO_VAR = "BOROS_CONTRACT_REPO";
/** The repository whose board gets a FIX card when the fake and GitHub disagree (`owner/name`). */
export const FILE_REPO_VAR = "BOROS_CONTRACT_FILE_REPO";

export const SKIP_MESSAGE = `GitHub contract suite skipped: the ${TOKEN_VAR} secret is not set. Set it (a token with the repo and project scopes) and ${REPO_VAR} (owner/name of a sandbox repository) to run it.`;

export interface ContractTarget {
  token: string;
  /** The sandbox repository the scenario writes to. */
  sandbox: string;
  /** The repository that gets the FIX card, under project `boros` (board `boros: boros`). */
  fileRepo: string;
}

const OWNER_NAME = /^[\w.-]+\/[\w.-]+$/;

function ownerName(env: Record<string, string | undefined>, name: string): string {
  const value = env[name]?.trim() ?? "";
  if (!OWNER_NAME.test(value)) throw new Error(`${name} must be owner/name, got "${value}"`);
  return value;
}

/** The target from the environment; `{ skip }` without the token; throws when the rest is missing or malformed. */
export function contractTarget(env: Record<string, string | undefined>): ContractTarget | { skip: string } {
  const token = env[TOKEN_VAR]?.trim();
  if (!token) return { skip: SKIP_MESSAGE };
  return { token, sandbox: ownerName(env, REPO_VAR), fileRepo: ownerName(env, FILE_REPO_VAR) };
}
