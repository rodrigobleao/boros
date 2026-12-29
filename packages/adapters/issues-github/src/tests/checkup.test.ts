import type { Finding, ProjectConfig } from "@boros/application";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHubCheckup } from "../checkup.ts";
import { BLOG, REPOSITORY, type Stage, shopWith, stages } from "../testing/shop.ts";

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

  it("takes an answer about the repository in another shape for one that tells no role", async () => {
    const opened = await stage.open();
    opened.github.answer = (call) =>
      call.path === `/repos/${REPOSITORY}` ? { status: 200, body: "[]" } : undefined;
    expect(await lookAt(opened, opened.project)).toEqual(ok(`${READS_ISSUES} ${NOT_TOLD}`));
  });

  it("says so when one of several things is not told, also when it is not the last", async () => {
    const opened = await stage.open();
    const project = shopWith(opened.helper.program, { pullRequests: { repository: "acme/site" } });
    opened.github.answer = (call) =>
      call.path === `/repos/${REPOSITORY}`
        ? { status: 200, body: {}, headers: { "x-oauth-scopes": "repo" } }
        : undefined;
    expect(await lookAt(opened, project)).toEqual(
      ok(
        `GitHub takes the secret of the project, and the issues of ${REPOSITORY}, the pull requests of acme/site can be read. ${NOT_TOLD}`,
      ),
    );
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

  it("asks no scope that writes of a project that only reads checks there, and says what it does there", async () => {
    const opened = await stage.open();
    const { issues: _issues, ...rest } = shopWith(opened.helper.program, {
      checks: { repository: REPOSITORY },
    });
    const onlyReads = ok(
      `GitHub takes the secret of the project, and the checks of ${REPOSITORY} can be read. boros reads there, and what it sends, it sends with git. It also asks GitHub to run again a check that was not judged: whether the token may is known the first time it asks.`,
    );
    for (const scopes of ["read:org", "repo", null]) {
      opened.github.scopes = scopes;
      expect(await lookAt(opened, rest)).toEqual(onlyReads);
    }
  });

  it("is not kept from knowing by what it only reads, when what it writes is told", async () => {
    const opened = await stage.open();
    const project = shopWith(opened.helper.program, { checks: { repository: "acme/site" } });
    opened.github.answer = (call) =>
      call.path === "/repos/acme/site"
        ? { status: 200, body: {}, headers: { "x-oauth-scopes": "repo" } }
        : undefined;
    expect(await lookAt(opened, project)).toEqual(
      ok(
        `GitHub takes the secret of the project, and the issues of ${REPOSITORY}, the checks of acme/site can be read. ${MAY_WRITE}`,
      ),
    );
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

  it("asks the role Write for checks, which need a branch, and a scope that writes for pull requests", async () => {
    const opened = await stage.open();
    const { issues: _issues, ...checked } = shopWith(opened.helper.program, {
      checks: { repository: REPOSITORY },
    });
    opened.github.permissions = { pull: true, triage: true, push: false };
    expect(await lookAt(opened, checked)).toEqual(
      wrong(
        `The account of the secret may not push to ${REPOSITORY}, which the checks of the project need.`,
        BETTER_ROLE,
      ),
    );

    const { issues: _asked, ...recorded } = shopWith(opened.helper.program, {
      pullRequests: { repository: REPOSITORY },
    });
    opened.github.permissions = { pull: true, push: true };
    opened.github.scopes = "read:org";
    expect(await lookAt(opened, recorded)).toEqual(
      wrong(
        `The secret is a token whose scopes do not let it write to a repository, and boros writes the pull requests of ${REPOSITORY}.`,
        BETTER_SCOPES,
      ),
    );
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
