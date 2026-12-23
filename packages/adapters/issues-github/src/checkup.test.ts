import type { Finding, ProjectConfig } from "@boros/application";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHubCheckup } from "./checkup.ts";
import { credentialProgram } from "./testing/credentials.ts";
import { BLOG, REPOSITORY, type Stage, shopWith, stages } from "./testing/shop.ts";

const stage = stages();
afterEach(async () => {
  vi.unstubAllGlobals();
  await stage.close();
});

const MAY_WRITE =
  "The scopes of the token and the role of its account let boros write what the project asks.";
const NOT_TOLD =
  "GitHub does not tell what a token of this kind may write: that is known the first time boros writes there.";
const READS_ISSUES = `GitHub takes the secret of the project, and the issues of ${REPOSITORY} can be read.`;

/** What a look at one project finds, with the GitHub of a stage. It never says the secret. */
async function lookAt({ github }: Stage, project: ProjectConfig): Promise<Finding> {
  const found = await new GitHubCheckup({ api: github.url, timeoutMs: 300 }).examine({ projects: [project] });
  expect(found).toHaveLength(1);
  expect(JSON.stringify(found)).not.toContain(github.token);
  return found[0] ?? { name: "nothing", status: "absent", seen: "nothing" };
}

const ok = (seen: string) => ({ name: "GitHub", project: "shop", status: "ok", seen });
const wrong = (seen: string, advice: string) => ({
  name: "GitHub",
  project: "shop",
  status: "wrong",
  seen,
  advice,
});

const CHECK_THE_TOKEN =
  "Check the name of the repository in the project file, and that the token which the program of `remote.credentials` hands over still works and may read that repository.";
const BETTER_SCOPES =
  "Make a token with the scope `repo`, or `public_repo` when the repository is public, and let the program of `remote.credentials` hand it over.";
const BETTER_ROLE =
  "Give that account the role Write in the repository. The role Triage is enough for a project that names issues only.";

describe("a look at GitHub, for a project", () => {
  it("names itself, and finds nothing to look at in a project that names nothing of GitHub", async () => {
    const opened = await stage.open();
    const part = new GitHubCheckup({ api: opened.github.url });
    expect(part.about).toBe("GitHub");
    expect(await part.examine({ projects: [BLOG] })).toEqual([
      {
        name: "GitHub",
        project: "blog",
        status: "absent",
        seen: "The project names no issues, no checks and no pull requests of GitHub.",
      },
    ]);
    expect(opened.github.calls).toEqual([]);
    expect(opened.helper.times()).toBe(0);
  });

  it("reads the repository and one issue with the secret of the program, and writes nothing", async () => {
    const opened = await stage.open();
    opened.github.open(REPOSITORY);

    expect(await lookAt(opened, opened.project)).toEqual(ok(`${READS_ISSUES} ${MAY_WRITE}`));

    expect(opened.github.asked()).toEqual([
      `GET /repos/${REPOSITORY}`,
      `GET /repos/${REPOSITORY}/issues?per_page=1`,
    ]);
    for (const call of opened.github.calls) {
      expect(call.headers.authorization).toBe(`Bearer ${opened.github.token}`);
      expect(call.headers["user-agent"]).toBe("boros");
    }
    expect(opened.helper.seen().question).toBe("protocol=https\nhost=github.com\n\n");
    expect(opened.github.issuesOf(REPOSITORY)[0]).toMatchObject({ state: "open", comments: [] });
  });

  it("looks at everything the project asks of GitHub, each in its repository, in one order", async () => {
    const opened = await stage.open();
    const project = shopWith(opened.helper.program, {
      checks: { repository: REPOSITORY },
      pullRequests: { repository: "acme/site" },
    });

    expect(await lookAt(opened, project)).toEqual(
      ok(
        `GitHub takes the secret of the project, and the issues of ${REPOSITORY}, the checks of ${REPOSITORY}, the pull requests of acme/site can be read. ${MAY_WRITE}`,
      ),
    );
    expect(opened.github.asked()).toEqual([
      `GET /repos/${REPOSITORY}`,
      `GET /repos/${REPOSITORY}/issues?per_page=1`,
      `GET /repos/${REPOSITORY}`,
      `GET /repos/${REPOSITORY}/commits/HEAD/check-runs?per_page=1`,
      "GET /repos/acme/site",
      "GET /repos/acme/site/pulls?per_page=1",
    ]);
  });

  it("says what it cannot know: a token that GitHub tells no scopes of, or an account it tells no role of", async () => {
    const opened = await stage.open();
    opened.github.scopes = null;
    expect(await lookAt(opened, opened.project)).toEqual(ok(`${READS_ISSUES} ${NOT_TOLD}`));

    opened.github.scopes = "repo";
    opened.github.permissions = undefined;
    expect(await lookAt(opened, opened.project)).toEqual(ok(`${READS_ISSUES} ${NOT_TOLD}`));
  });

  it("says so when one of several things is not told, also when it is not the last", async () => {
    const opened = await stage.open();
    const project = shopWith(opened.helper.program, { pullRequests: { repository: "acme/site" } });
    opened.github.answer = (call) =>
      call.path === `/repos/${REPOSITORY}`
        ? { status: 200, body: {}, headers: { "x-oauth-scopes": "repo" } }
        : undefined;
    expect((await lookAt(opened, project)).seen).toContain(NOT_TOLD);
  });

  it("takes any scope that writes to a repository, wherever it stands among the scopes", async () => {
    const opened = await stage.open();
    for (const scopes of ["public_repo", "gist, repo", "repo,workflow"]) {
      opened.github.scopes = scopes;
      expect(await lookAt(opened, opened.project)).toEqual(ok(`${READS_ISSUES} ${MAY_WRITE}`));
    }
  });

  it("is wrong when the scopes of the token let it write to no repository, and boros would write there", async () => {
    const opened = await stage.open();
    for (const scopes of ["read:org, gist", "", "repo:status"]) {
      opened.github.scopes = scopes;
      expect(await lookAt(opened, opened.project)).toEqual(
        wrong(
          `The secret is a token whose scopes do not let it write to a repository, and boros writes the issues of ${REPOSITORY}.`,
          BETTER_SCOPES,
        ),
      );
    }
  });

  it("asks no scope that writes of a project that only reads checks through GitHub", async () => {
    const opened = await stage.open();
    opened.github.scopes = "read:org";
    const { issues: _issues, ...rest } = shopWith(opened.helper.program, {
      checks: { repository: REPOSITORY },
    });
    expect((await lookAt(opened, rest)).status).toBe("ok");
  });

  it("takes the role Triage for issues, and asks the role Write for what needs a branch", async () => {
    const opened = await stage.open();
    opened.github.permissions = { pull: true, triage: true, push: false };
    expect((await lookAt(opened, opened.project)).status).toBe("ok");

    const { issues: _issues, ...recorded } = shopWith(opened.helper.program, {
      pullRequests: { repository: REPOSITORY },
    });
    expect(await lookAt(opened, recorded)).toEqual(
      wrong(
        `The account of the secret may not push to ${REPOSITORY}, which the pull requests of the project need.`,
        BETTER_ROLE,
      ),
    );

    opened.github.permissions = { pull: true, triage: false, push: true };
    expect((await lookAt(opened, opened.project)).status).toBe("ok");
    expect((await lookAt(opened, recorded)).status).toBe("ok");
  });

  it("is wrong when the account may only read a repository whose issues boros closes", async () => {
    const opened = await stage.open();
    opened.github.permissions = { pull: true };
    expect(await lookAt(opened, opened.project)).toEqual(
      wrong(
        `The account of the secret may not triage ${REPOSITORY}, which the issues of the project need.`,
        BETTER_ROLE,
      ),
    );
  });
});

describe("a look at GitHub that is refused", () => {
  it("is wrong when GitHub does not take the secret, and reads no further", async () => {
    const opened = await stage.open();
    const { program } = credentialProgram(`${opened.folder}/other`, "another-secret");
    expect(await lookAt(opened, shopWith(program))).toEqual(
      wrong(
        `GitHub answered 401 when asked for the repository ${REPOSITORY} with the secret of the project.`,
        CHECK_THE_TOKEN,
      ),
    );
    expect(opened.github.asked()).toEqual([`GET /repos/${REPOSITORY}`]);
  });

  it("is wrong when the secret may not read what the project asks, and names it", async () => {
    const opened = await stage.open();
    opened.github.answer = (call) =>
      call.path.includes("/issues")
        ? { status: 403, body: { message: "Resource not accessible" } }
        : undefined;
    expect(await lookAt(opened, opened.project)).toEqual(
      wrong(
        `GitHub answered 403 when asked to read the issues of ${REPOSITORY}.`,
        "Give the token the right to read the issues of that repository.",
      ),
    );
  });

  it("stops at the first thing that is wrong among several", async () => {
    const opened = await stage.open();
    opened.github.answer = (call) => (call.path.includes("/issues") ? { status: 404 } : undefined);
    const project = shopWith(opened.helper.program, { pullRequests: { repository: REPOSITORY } });
    expect((await lookAt(opened, project)).seen).toBe(
      `GitHub answered 404 when asked to read the issues of ${REPOSITORY}.`,
    );
    expect(opened.github.asked()).toHaveLength(2);
  });

  it("is wrong when GitHub gives no answer, and says only that", async () => {
    const opened = await stage.open();
    opened.github.answer = () => "silence";
    expect(await lookAt(opened, opened.project)).toEqual(
      wrong(
        "GitHub gave no answer when it was read with the secret of the project.",
        "Check that this machine reaches GitHub, and run the check again.",
      ),
    );
  });

  it("is wrong when the credential program hands over no secret, and repeats nothing it printed", async () => {
    const opened = await stage.open();
    const advice =
      "Run the program of `remote.credentials` by hand with the word `get` after its own, and give it the lines `protocol=https` and `host=github.com` and an empty line: it has to print a line that starts with `password=`.";

    const silent = credentialProgram(`${opened.folder}/silent`, "", "echo 'fatal: the-vault-is-locked'");
    expect(await lookAt(opened, shopWith(silent.program))).toEqual(
      wrong("The credential program of the project answered with no secret for github.com.", advice),
    );

    expect(await lookAt(opened, shopWith([`${opened.folder}/no-such-program`]))).toEqual(
      wrong(
        "The credential program of the project did not hand over the secret of github.com: it failed, or took too long.",
        advice,
      ),
    );
    expect(opened.github.calls).toEqual([]);
  });
});

describe("a look at GitHub, as it is wired", () => {
  it("reads GitHub itself when no other address is given, follows no redirection, and looks at every project", async () => {
    const opened = await stage.open();
    const asked: { address: string; redirect: unknown; method: unknown; timed: boolean }[] = [];
    vi.stubGlobal("fetch", async (address: unknown, init: RequestInit = {}) => {
      asked.push({
        address: String(address),
        redirect: init.redirect,
        method: init.method,
        timed: init.signal instanceof AbortSignal,
      });
      return new Response("{}", { status: 200 });
    });

    const found = await new GitHubCheckup().examine({ projects: [BLOG, opened.project] });

    expect(found.map((finding) => `${finding.project} ${finding.status}`)).toEqual([
      "blog absent",
      "shop ok",
    ]);
    expect(asked).toEqual([
      {
        address: `https://api.github.com/repos/${REPOSITORY}`,
        redirect: "error",
        method: undefined,
        timed: true,
      },
      {
        address: `https://api.github.com/repos/${REPOSITORY}/issues?per_page=1`,
        redirect: "error",
        method: undefined,
        timed: true,
      },
    ]);
  });
});
