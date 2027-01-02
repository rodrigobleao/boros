import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Application,
  type Finding,
  ProjectConfigSchema,
  readHealthOfBoros,
  recordStartOfBoros,
} from "@boros/application";
import { CommitIdSchema, InstantSchema, ProjectIdSchema } from "@boros/kernel";
import { ClaudeQuota } from "@boros/runtime-claude";
import { gitOutput } from "@boros/workspace-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTrialOfUpdate } from "../../updates/update-trial.ts";
import { compose, type Installation, withPartsOfServing } from "../compose.ts";

const checkoutThatRuns = vi.hoisted(() => ({ folder: "" }));
vi.mock("../../updates/commit.ts", () => ({
  commitOf: () => undefined,
  get THIS_BOROS() {
    return checkoutThatRuns.folder;
  },
}));

const FOLDER_WITH_NO_ROOM = process.platform === "linux" ? "/proc" : "/dev";
const NOON = InstantSchema.parse(Date.UTC(2026, 11, 26, 12));

const RUNNING = CommitIdSchema.parse("a".repeat(40));

const shop = ProjectConfigSchema.parse({
  id: "shop",
  organization: "acme",
  repository: "/repositories/shop.git",
  notices: { url: "https://example.test/hook", secretVariable: "SHOP_NOTICE_SECRET" },
});
const tea = ProjectConfigSchema.parse({ ...shop, id: "tea", repository: "/repositories/tea.git" });
const blog = ProjectConfigSchema.parse({ ...shop, id: "blog", repository: "/repositories/blog.git" });

let folder: string;
let dataDir: string;
let composed: Application[];
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "boros-compose-parts-"));
  dataDir = join(folder, "data");
  composed = [];
});
afterEach(async () => {
  await closeStoresOfComposedApplications();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

async function closeStoresOfComposedApplications(): Promise<void> {
  for (const app of composed.splice(0)) await app.store.close();
}

function composeUntilTestEnds(more: Partial<Installation> = {}): Application {
  const app = compose({ dataDir, project: shop, ...more });
  composed.push(app);
  return app;
}

async function examinePartOfServing(about: string): Promise<Finding[] | undefined> {
  const serving = withPartsOfServing(composeUntilTestEnds(), dataDir, "127.0.0.1:9000");
  return serving.parts.find((part) => part.about === about)?.examine({ projects: [shop] });
}

describe("how to work, as an installation tells each kind of run", () => {
  it.each([
    ["plan", "plan.md"],
    ["implement", "implement.md"],
    ["review", "review.md"],
    ["propose", "propose.md"],
    ["interview", "interview.md"],
    ["issues", "issues.md"],
  ] as const)("is for %s the text of the file %s", (kind, file) => {
    const text = readFileSync(join(import.meta.dirname, "..", "..", "..", "skills", file), "utf8");
    expect(composeUntilTestEnds().skills[kind]).toBe(text);
  });

  it("is another text for each kind", () => {
    const { plan, implement, review, propose, diagnose, interview, issues } = composeUntilTestEnds().skills;
    expect(new Set([plan, implement, review, propose, diagnose, interview, issues]).size).toBe(7);
  });
});

describe("the directory of projects of an installation with others", () => {
  it("finds each project by its id, and nothing for an id that no project has", () => {
    const { projects } = composeUntilTestEnds({ others: [tea, blog] });
    expect(projects.find(ProjectIdSchema.parse("shop"))).toBe(shop);
    expect(projects.find(ProjectIdSchema.parse("tea"))).toBe(tea);
    expect(projects.find(ProjectIdSchema.parse("blog"))).toBe(blog);
    expect(projects.find(ProjectIdSchema.parse("books"))).toBeUndefined();
  });

  it("gives the first project and then the others, in the order they were given", () => {
    const { projects } = composeUntilTestEnds({ others: [tea, blog] });
    expect(projects.all()).toEqual([shop, tea, blog]);
  });
});

describe("the quota of a runtime of an installation", () => {
  it("is read once for two who ask at once, and again when it is stale by the clock of the machine", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOON });
    const windows = [{ name: "5 hours", usedPercent: 40, resetsAt: undefined }];
    const readClaude = vi.spyOn(ClaudeQuota.prototype, "read").mockResolvedValue({ windows });
    const { quotas } = composeUntilTestEnds();

    const answers = await Promise.all([quotas.read("claude"), quotas.read("claude")]);
    expect(answers).toEqual([windows, windows]);
    expect(readClaude).toHaveBeenCalledTimes(1);

    vi.setSystemTime(NOON + 29_999);
    await quotas.read("claude");
    expect(readClaude).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOON + 30_000);
    await quotas.read("claude");
    expect(readClaude).toHaveBeenCalledTimes(2);
  });
});

describe("the settings of an installation that is given none", () => {
  it("are those of the policy file in its data folder", () => {
    mkdirSync(dataDir);
    writeFileSync(join(dataDir, "policy.yaml"), "maxConcurrentStreams: 7\nisolation:\n  gates: open\n");
    const { policy, isolation } = composeUntilTestEnds();
    expect(policy.maxConcurrentStreams).toBe(7);
    expect(isolation.gates).toBe("open");
  });

  it("keep the paths of the isolation as they are written, with their marks and nothing that boros adds", () => {
    mkdirSync(dataDir);
    const written = 'isolation:\n  deniedReadPaths: ["keys", { path: "codes", toCome: true }]\n';
    writeFileSync(join(dataDir, "policy.yaml"), written);
    const { isolation, writtenIsolation } = composeUntilTestEnds();
    expect(writtenIsolation.isolation).toMatchObject({
      deniedReadPaths: ["keys", "codes"],
      protectedPaths: [],
    });
    expect(writtenIsolation.isolationToCome).toMatchObject({
      deniedReadPaths: ["codes"],
      protectedPaths: [],
    });
    expect(isolation.deniedReadPaths.length).toBeGreaterThan(2);
  });
});

describe("the disk of an installation", () => {
  it("is the volume that its data folder is on, and not the one of another folder", async () => {
    const { disk } = composeUntilTestEnds();
    expect(await disk.freeBytes()).toBeGreaterThan(0);

    await closeStoresOfComposedApplications();
    rmSync(dataDir, { recursive: true });
    symlinkSync(FOLDER_WITH_NO_ROOM, dataDir);
    expect(await disk.freeBytes()).toBe(0);
  });
});

describe("the vital signs of an installation", () => {
  it("are those of its data folder, and say that no boros is at work while none is", async () => {
    const app = composeUntilTestEnds();
    await recordStartOfBoros(app, { version: "0.6.0", commit: RUNNING, at: NOON });
    const limits = { proveWithinMinutes: 3, maxEndsBeforeProof: 0 };
    openTrialOfUpdate(dataDir, { folder: "/boros", left: RUNNING, taken: RUNNING, limits, tablesOfLeft: 14 });
    writeFileSync(join(dataDir, "last-good-pass.json"), JSON.stringify({ endedWellAt: NOON }));
    const { status, checks } = await readHealthOfBoros(app);

    expect(status).toBe("fail");
    expect(checks).toMatchObject([
      { name: "the work", status: "fail", since: NOON },
      { name: "the last backup", status: "warn" },
      { name: "the disk" },
      { name: "the queue", status: "pass" },
      { name: "the version", status: "warn", seen: expect.stringContaining("on trial") },
    ]);
  });
});

describe("the code of boros, as an installation asks what changed in it", () => {
  it("is the checkout that this boros runs from, and not the repository of a project", async () => {
    checkoutThatRuns.folder = join(folder, "boros");
    mkdirSync(checkoutThatRuns.folder);
    await gitOutput(checkoutThatRuns.folder, ["init", "--quiet"]);
    const commitRule = async (rule: string) => {
      writeFileSync(join(checkoutThatRuns.folder, "a-rule.grit"), rule);
      await gitOutput(checkoutThatRuns.folder, ["add", "--all"]);
      await gitOutput(checkoutThatRuns.folder, ["commit", "--quiet", "--message", "Change the rule"]);
      return CommitIdSchema.parse(await gitOutput(checkoutThatRuns.folder, ["rev-parse", "HEAD"]));
    };
    const stoppedUnder = await commitRule("refuse every comment\n");
    const running = await commitRule("refuse most comments\n");

    expect(await composeUntilTestEnds().codeOfBoros.pathsChangedInBoros(stoppedUnder, running)).toStrictEqual(
      { kind: "told", paths: ["a-rule.grit"] },
    );
  });
});

describe("the parts of a boros that serves", () => {
  it("look at the database of the data folder that it serves", async () => {
    expect(await examinePartOfServing("database")).toMatchObject([
      { status: "ok", where: join(folder, "data", "boros.db") },
    ]);
  });

  it("look for what signs the notices in the environment of the process", async () => {
    vi.stubEnv("SHOP_NOTICE_SECRET", "a secret of the test");
    expect(await examinePartOfServing("notices")).toMatchObject([{ project: "shop", status: "ok" }]);
  });

  it("look for the installed service in the home of the user who runs it", async () => {
    const agents = join(folder, "home", "Library", "LaunchAgents");
    mkdirSync(agents, { recursive: true });
    writeFileSync(
      join(agents, "dev.boros.serve.plist"),
      "<array><string>--listen</string><string>127.0.0.1:9100</string></array>\n",
    );
    vi.stubEnv("HOME", join(folder, "home"));
    expect(await examinePartOfServing("listen address")).toMatchObject([
      {
        status: "ok",
        where: join(agents, "dev.boros.serve.plist"),
        seen: expect.stringContaining("boros listens on 127.0.0.1:9100,"),
      },
    ]);
  });
});
