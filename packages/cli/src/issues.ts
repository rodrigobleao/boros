import type { Application, Notifier, Troubles } from "@boros/application";
import { GITHUB_API, GitHubChecks, GitHubIssues, GitHubPullRequests } from "@boros/issues-github";

/**
 * The variable that names another address for the API of GitHub. It is for the tests of boros,
 * which play GitHub on this machine, and takes an address of this machine and no other: the secret
 * of a project goes to GitHub, or it stays here.
 */
export const GITHUB_API_VARIABLE = "BOROS_GITHUB_API_URL";

/** An address of this machine, with its port, and nothing after it. */
const ON_THIS_MACHINE = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]{1,5}$/;

/** Where the API of GitHub is: where GitHub has it, unless the variable names a server of this machine. */
export function apiFrom(environment: Readonly<Record<string, string | undefined>>): string {
  const named = environment[GITHUB_API_VARIABLE];
  if (named === undefined || named === "") return GITHUB_API;
  if (!ON_THIS_MACHINE.test(named)) {
    throw new Error(
      `The variable ${GITHUB_API_VARIABLE} takes an address of this machine and nothing else, as in http://127.0.0.1:8080: the secret of a project is sent there.`,
    );
  }
  return named;
}

/**
 * Tells every one of them that a stream is over. One that fails does not keep the others from
 * being told: the failure is passed on when all were told, so that the notice is tried again, and
 * each of them may then get it twice, as a notice may be.
 */
export function toEvery(notifiers: readonly Notifier[]): Notifier {
  return {
    announce: async (project, notice) => {
      const told = await Promise.allSettled(notifiers.map((each) => each.announce(project, notice)));
      for (const one of told) if (one.status === "rejected") throw one.reason;
    },
  };
}

/**
 * What GitHub is to boros, beside what already tells the end of a stream: its issues are the place
 * where work is asked of a project and one more place where its end is told, its workflows are
 * the checks of a project that run where its remote is, and its pull requests are the record of
 * what enters the trunk of a project. An issue that is read wrong is told among the troubles.
 */
export function withGitHub(
  notifier: Notifier,
  troubles: Troubles,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Pick<Application, "notifier" | "inbox" | "checks" | "records"> {
  const api = apiFrom(environment);
  const issues = new GitHubIssues({ api, troubles });
  return {
    notifier: toEvery([notifier, issues]),
    inbox: issues,
    checks: new GitHubChecks({ api }),
    records: new GitHubPullRequests({ api }),
  };
}
