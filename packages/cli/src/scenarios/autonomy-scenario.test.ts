import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { credentialProgram, FakeGitHub, reachOnly } from "@boros/issues-github/testing";
import { commitAt, createRemote, fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { GITHUB_API_VARIABLE } from "../installation/issues.ts";
import { DERIVED_ID_CHARS } from "../shared/ids.ts";
import {
  installTestProject,
  requestOf,
  startInstallation,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "../testing/installation.ts";

/** These tests run the real command, real git, a real database and a server that plays GitHub. */
const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

/** A change of the highest tier under the default policy, which lets in up to T2: a file of secrets. */
const SETTINGS = { title: "Add the settings of production", path: ".env.production", content: "TOKEN=abc\n" };

const ABOVE =
  "The change is T3, above the T2 that this request lets into the trunk by itself. .env.production is T3. Ask again with `autonomy` T3 to let it in, or let this one in with `boros authorize`.";

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
  writeFileSync(
    join(installed.folder, "project.json"),
    JSON.stringify({ ...installed.project, repository: "project.git" }),
  );
  writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
});
afterEach(() => installed.remove());

const withProject = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

function boros(...args: string[]) {
  return spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...args], {
    cwd: installed.folder,
    encoding: "utf8",
  });
}

function submit(name: string, request: object): void {
  writeFileSync(join(installed.folder, `${name}.json`), JSON.stringify(request));
  expect(boros("submit", `${name}.json`, ...withProject).stdout).toBe(`${name}  accepted\n`);
}

describe("a request file that says up to which tier its change enters the trunk by itself", () => {
  it(
    "takes into the trunk the change that parks the same request when it names no tier, and nobody is waited for",
    async () => {
      const { repository } = installed.project;
      const trunkBefore = await commitAt(repository, "main");
      submit("plain", requestOf("plain", SETTINGS));
      submit("named", { ...requestOf("named", SETTINGS), autonomy: "T3" });

      const lines = boros("run", ...withProject)
        .stdout.trimEnd()
        .split("\n");
      expect(lines).toEqual([
        expect.stringMatching(/^plain {2}parked: needs_authorization\. .* {2}\(2 sessions, /),
        expect.stringMatching(/^named {2}merged at [0-9a-f]{10} {2}\(2 sessions, /),
      ]);
      expect(lines[0]).toContain(`plain  parked: needs_authorization. ${ABOVE}`);

      // The trunk holds the work of the request that named its tier, and the other is kept on its branch.
      const kept = await commitAt(repository, "boros/plain");
      expect(await commitAt(repository, "main")).not.toBe(trunkBefore);
      expect(await commitAt(repository, "main")).not.toBe(kept);
      expect(await fileAt(repository, "main", ".env.production")).toBe("TOKEN=abc");
      expect(await fileAt(repository, "boros/plain", ".env.production")).toBe("TOKEN=abc");

      // Each history says what its request named, and the summary says how the other is let in.
      const named = boros("history", "named", ...withProject).stdout.split("\n");
      expect(named[0]).toMatch(
        / {2}stream planned in 1 step by owner, autonomy T3, forecast \$50\.00 for the whole stream from the budget of the policy: Sell books in the shop\.$/,
      );
      const plain = boros("history", "plain", ...withProject).stdout.split("\n");
      expect(plain[0]).toMatch(
        / {2}stream planned in 1 step by owner, forecast \$50\.00 for the whole stream from the budget of the policy: Sell books in the shop\.$/,
      );
      const summary = boros("summary", ...withProject).stdout.split("\n");
      const at = summary.indexOf("ended above what its request lets into the trunk:");
      expect(summary.slice(at + 1, at + 3)).toEqual([
        `  plain (Sell books in the shop.)  head ${kept.slice(0, 10)}, tier T3: ${ABOVE}`,
        `    to let it in: boros authorize plain --commit ${kept}`,
      ]);
      expect(summary).toContain("stopped: nothing");

      // Nothing is under way and nothing waits: one more run changes nothing.
      expect(boros("status", ...withProject).stdout.split("\n")[0]).toBe(
        "0 under way, 1 merged in the last 24 hours",
      );
      const trunk = await commitAt(repository, "main");
      expect(
        boros("run", ...withProject)
          .stdout.trimEnd()
          .split("\n"),
      ).toEqual(lines);
      expect(await commitAt(repository, "main")).toBe(trunk);
    },
    TIMEOUT_MS,
  );

  it(
    "is refused, and opens no stream, when it names a tier that there is not",
    () => {
      // An installation that is there: a request that is refused starts none, and status reads this one.
      startInstallation(installed);
      writeFileSync(
        join(installed.folder, "wrong.json"),
        JSON.stringify({ ...requestOf("wrong", SETTINGS), autonomy: "T4" }),
      );
      const refused = boros("submit", "wrong.json", ...withProject);
      expect(refused.status).not.toBe(0);
      expect(refused.stdout).toBe("");
      expect(boros("status", ...withProject).stdout).toBe("0 under way, 0 merged in the last 24 hours\n");
    },
    TIMEOUT_MS,
  );
});

describe("an issue that says by a label up to which tier its change enters the trunk by itself", () => {
  const REPOSITORY = "acme/shop";
  let github: FakeGitHub;
  let project: ProjectConfig;
  let remote: string;
  let unguard: () => void;

  beforeEach(async () => {
    github = await FakeGitHub.start();
    const helper = credentialProgram(join(installed.folder, "credentials"), github.token);
    remote = await createRemote(installed.folder, installed.project.repository);
    project = ProjectConfigSchema.parse({
      ...installed.project,
      remote: { url: remote, credentials: helper.program },
      issues: { repository: REPOSITORY, label: "boros", authors: ["ana"] },
    });
    process.env[GITHUB_API_VARIABLE] = github.url;
    // Wiring that is wrong fails these tests, and never asks the real GitHub.
    unguard = reachOnly(github.url);
  });
  afterEach(async () => {
    unguard();
    delete process.env[GITHUB_API_VARIABLE];
    await github.close();
  });

  /** What the scripted runtime plans: a request that is already a plan, whose one step writes the file of secrets. */
  const title = JSON.stringify({
    steps: [
      {
        title: SETTINGS.title,
        instructions: JSON.stringify({
          actions: [{ kind: "write", path: SETTINGS.path, content: SETTINGS.content }],
        }),
      },
    ],
    assumptions: [],
  });

  it(
    "reaches the trunk and is closed, where the same issue without the label ends parked and is told how it is let in",
    async () => {
      const plain = github.open(REPOSITORY, { title });
      const named = github.open(REPOSITORY, { title, labels: ["boros", "autonomy:T3"] });
      const app = compose({ ...installed, project });
      try {
        await work(app, installed.dataDir);
        expect(await overview(app)).toEqual([
          expect.stringMatching(/^issue-1 {2}parked: needs_authorization\. /),
          expect.stringMatching(/^issue-2 {2}merged at [0-9a-f]{10} /),
        ]);
      } finally {
        await app.store.close();
      }

      expect(await fileAt(remote, "main", ".env.production")).toBe("TOKEN=abc");
      expect(named.state).toBe("closed");
      expect(named.comments[0]).toBe(
        [
          "boros took this issue as the stream `issue-2`. It read the title, the text, the labels and the comments of whoever may ask for work, as they were then, and reads nothing that is written here later. The label `autonomy:T3` lets a change of up to T3 into the trunk by itself. How the work ends is said here.",
          "",
          "<!-- boros:taken -->",
        ].join("\n"),
      );
      expect(plain.state).toBe("open");
      expect(plain.comments[0]).not.toContain("autonomy");
      expect(plain.comments[1]).toMatch(
        new RegExp(
          [
            "^The stream `issue-1` stopped before the trunk, and is parked: `needs_authorization`\\.",
            "",
            "Why: the change is riskier than its request lets in, and nobody let it in\\.",
            "",
            "This issue stays open, and nothing waits for it\\. `boros authorize issue-1` lets this change into the trunk as it is\\. A new issue that also carries a label such as `autonomy:T3` asks again, and says what may enter\\.",
            "",
            `<!-- boros:parked [0-9a-f]{${DERIVED_ID_CHARS}} -->$`,
          ].join("\n"),
        ),
      );
    },
    TIMEOUT_MS,
  );
});
