/**
 * The release commands: the user's major (HEART-110), and the batched patch release now (Update now, boros#1390).
 * Daily, patch and stable releases need no command.
 */
export const RELEASE_USAGE = [
  "boros release major          release the next major version (only you can)",
  "boros release now            release the batched update now, as the Update now button does",
].join("\n");

const RELEASE_PATHS = new Map([
  ["major", "/api/cli/release/major"],
  ["now", "/api/cli/release/now"],
]);

/** The heart endpoint `boros release <args>` calls, or null when the arguments name no release command. */
export function releasePath(args: string[]): string | null {
  const [sub] = args;
  if (args.length !== 1 || !sub) return null;
  return RELEASE_PATHS.get(sub) ?? null;
}
