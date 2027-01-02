import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { IsolationSchema } from "../../agent/run-contract.ts";
import type { ProjectConfig } from "../../project/project.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { MemoryRepository } from "../../testing/memory-repository.ts";
import { TEST_POLICY } from "../../testing/projects.ts";
import { type FilesAndMovesOfTrunk, findSettingsWithoutFiles } from "../settings-without-files.ts";

type Trunk = readonly (readonly string[])[];

function projectNamed(id: string, generated: readonly unknown[] = []): ProjectConfig {
  return ProjectConfigSchema.parse({
    id,
    organization: "acme",
    repository: `/repositories/${id}.git`,
    generated,
  });
}

const SHOP = projectNamed("shop");
const BLOG = projectNamed("blog");

function policyWith(risk: object) {
  return PolicySchema.parse({ ...TEST_POLICY, risk });
}

const judgedBy = (...paths: unknown[]) => policyWith({ judges: { paths } });

function isolationWith(written: object, toCome: object = {}) {
  return { isolation: IsolationSchema.parse(written), isolationToCome: IsolationSchema.parse(toCome) };
}

function repositoryOf(trunk: Trunk): MemoryRepository {
  const repository = new MemoryRepository();
  for (const paths of trunk) {
    const files = new Map(paths.map((path) => [path, `the file ${path.split("/").at(-1)}`]));
    repository.trunk = repository.commit(files, repository.trunk);
  }
  return repository;
}

function trunksOf(trunks: Readonly<Record<string, Trunk>>) {
  const repositories = new Map(Object.entries(trunks).map(([id, trunk]) => [id, repositoryOf(trunk)]));
  const asked: string[] = [];
  const find = (what: string, { id }: ProjectConfig) => {
    asked.push(`${what} of ${id}`);
    const repository = repositories.get(id);
    if (repository === undefined) throw new Error(`no trunk in ${id}`);
    return repository;
  };
  const workspaces: FilesAndMovesOfTrunk = {
    listFilesOfTrunk: async (project, commit) => find("files", project).listFilesOfTrunk(project, commit),
    listMovesOldestFirst: async (project, upTo) =>
      find("history", project).listMovesOldestFirst(project, upTo),
  };
  return { asked, workspaces };
}

const ofJudges = (pattern: string, now: readonly unknown[] = []) => ({
  setting: { kind: "risk.judges.paths" },
  pattern,
  now,
});
const fileIn = (project: string, ...named: string[]) => ({
  project,
  files: { kind: "files", named, more: 0 },
});

describe("the patterns of a policy, held to the trunk", () => {
  it("are answered when they match no file, each with its setting, and the history is read once", async () => {
    const app = trunksOf({
      shop: [
        ["src/a.ts", "checks/judge.ts"],
        ["src/a.ts", "gates/judge.ts"],
      ],
    });
    const policy = policyWith({
      rules: [
        { tier: "T0", paths: ["src/**"] },
        { tier: "T3", paths: ["infra/**", "src/*.ts"] },
      ],
      judges: { paths: ["checks/**"], tests: ["proofs/**"] },
    });
    expect(await findSettingsWithoutFiles(app, { policy, projects: [SHOP] })).toEqual({
      written: 5,
      undecided: 0,
      notRead: [],
      withoutFiles: [
        { setting: { kind: "risk.rules", place: 2, tier: "T3" }, pattern: "infra/**", now: [] },
        ofJudges("checks/**", [fileIn("shop", "gates/judge.ts")]),
        { setting: { kind: "risk.judges.tests" }, pattern: "proofs/**", now: [] },
      ],
    });
    expect(app.asked).toEqual(["files of shop", "history of shop"]);
  });

  it("are none of the defaults, and then no trunk is read", async () => {
    const app = trunksOf({ shop: [["README.md"]] });
    const found = await findSettingsWithoutFiles(app, { policy: TEST_POLICY, projects: [SHOP] });
    expect(found).toEqual({ written: 0, undecided: 0, notRead: [], withoutFiles: [] });
    expect(app.asked).toEqual([]);
  });

  it("are held to the files alone when each matches one, and no history is read", async () => {
    const app = trunksOf({ shop: [["checks/judge.ts"], ["gates/judge.ts"]] });
    const found = await findSettingsWithoutFiles(app, { policy: judgedBy("gates/**"), projects: [SHOP] });
    expect(found).toEqual({ written: 1, undecided: 0, notRead: [], withoutFiles: [] });
    expect(app.asked).toEqual(["files of shop"]);
  });

  it("are not answered with the mark, and no trunk is read for them", async () => {
    const app = trunksOf({ shop: [["README.md"]] });
    const policy = judgedBy({ path: "checks/**", toCome: true }, { path: "README.md", toCome: true });
    const found = await findSettingsWithoutFiles(app, { policy, projects: [SHOP] });
    expect(found).toEqual({ written: 2, undecided: 0, notRead: [], withoutFiles: [] });
    expect(app.asked).toEqual([]);
  });

  it("are answered only when no project has a file for them, with where the files of each are now", async () => {
    const app = trunksOf({
      shop: [["checks/judge.ts"], ["gates/judge.ts"]],
      blog: [
        ["checks/rule.ts", "proofs/a.ts"],
        ["rules/rule.ts", "proofs/a.ts"],
      ],
    });
    const policy = judgedBy("checks/**", "proofs/**", "gates/**");
    const { withoutFiles } = await findSettingsWithoutFiles(app, { policy, projects: [SHOP, BLOG] });
    expect(withoutFiles).toEqual([
      ofJudges("checks/**", [fileIn("shop", "gates/judge.ts"), fileIn("blog", "rules/rule.ts")]),
    ]);
  });
});

describe("the paths of an isolation, held to the trunk", () => {
  const heldBy = async (written: object, toCome: object = {}) => {
    const app = trunksOf({
      shop: [
        ["old/keys/a.pem", "old/keys/b.pem"],
        ["new/a.pem", "new/b.pem", "notes"],
      ],
    });
    const writtenIsolation = isolationWith(written, toCome);
    return findSettingsWithoutFiles(app, { writtenIsolation, projects: [SHOP] });
  };

  it("are answered from each list when no file or folder has that name, and where the files are now", async () => {
    const written = {
      writablePaths: ["cache"],
      readablePaths: ["tools"],
      deniedReadPaths: ["old/keys"],
      protectedPaths: ["ne"],
    };
    expect((await heldBy(written)).withoutFiles).toEqual([
      { setting: { kind: "isolation.writablePaths" }, pattern: "cache", now: [] },
      { setting: { kind: "isolation.readablePaths" }, pattern: "tools", now: [] },
      {
        setting: { kind: "isolation.deniedReadPaths" },
        pattern: "old/keys",
        now: [fileIn("shop", "new/a.pem", "new/b.pem")],
      },
      { setting: { kind: "isolation.protectedPaths" }, pattern: "ne", now: [] },
    ]);
  });

  it.each(["new", "new/", "./new", "new//a.pem", "old/../new", ".", "notes"])(
    "match the file or the folder that %s names",
    async (path) => {
      expect(await heldBy({ protectedPaths: [path] })).toMatchObject({ written: 1, withoutFiles: [] });
    },
  );

  it.each(["/", "/new/gone", "~", "~/gone", "~other", "..", "../gone", "new/../../gone"])(
    "leave out %s, which is outside the repository",
    async (path) => {
      expect(await heldBy({ protectedPaths: [path] })).toMatchObject({ written: 0, withoutFiles: [] });
    },
  );

  it("are not answered with the mark, which counts for the list it is written in", async () => {
    const written = { deniedReadPaths: ["keys", "codes"], protectedPaths: ["keys"] };
    const { withoutFiles } = await heldBy(written, { deniedReadPaths: ["keys"] });
    expect(withoutFiles.map(({ setting, pattern }) => `${setting.kind} ${pattern}`)).toEqual([
      "isolation.deniedReadPaths codes",
      "isolation.protectedPaths keys",
    ]);
  });
});

describe("the generated files of a project, held to its own trunk", () => {
  it("are exact paths, answered with their project, and not with the mark", async () => {
    const shop = projectNamed("shop", ["pnpm.lock", "*.lock", "web", { path: "a.lock", toCome: true }]);
    const blog = projectNamed("blog", ["pnpm.lock"]);
    const app = trunksOf({
      shop: [["web/pnpm.lock"]],
      blog: [["pnpm.lock"]],
      tea: [["README.md"]],
    });
    const projects = [shop, blog, projectNamed("tea")];
    expect(await findSettingsWithoutFiles(app, { projects })).toEqual({
      written: 5,
      undecided: 0,
      notRead: [],
      withoutFiles: ["pnpm.lock", "*.lock", "web"].map((pattern) => ({
        setting: { kind: "generated", project: "shop" },
        pattern,
        now: [],
      })),
    });
    expect(app.asked).toEqual(["files of shop", "files of blog", "history of shop"]);
  });

  it("are looked for in the history of their own project alone", async () => {
    const shop = projectNamed("shop", ["pnpm.lock"]);
    const moved: Trunk = [["pnpm.lock"], ["web/pnpm.lock"]];
    const app = trunksOf({ shop: moved, blog: moved });
    const policy = judgedBy("web/**", "checks/**");
    const { withoutFiles } = await findSettingsWithoutFiles(app, { policy, projects: [shop, BLOG] });
    expect(withoutFiles).toEqual([
      ofJudges("checks/**"),
      {
        setting: { kind: "generated", project: "shop" },
        pattern: "pnpm.lock",
        now: [fileIn("shop", "web/pnpm.lock")],
      },
    ]);
  });
});

describe("what cannot be known of the settings", () => {
  const shop = projectNamed("shop", ["gone.lock"]);
  const gone = projectNamed("gone", ["gone.lock"]);
  const filesNotRead = { project: "gone", part: "files", why: "no trunk in gone" };
  const ofShop = { setting: { kind: "generated", project: "shop" }, pattern: "gone.lock", now: [] };

  it("is a failure of the project whose trunk cannot be read, and no pattern of the policy is answered", async () => {
    const app = trunksOf({ shop: [["checks/judge.ts"]] });
    const policy = judgedBy("checks/**", "proofs/**");
    expect(await findSettingsWithoutFiles(app, { policy, projects: [gone, shop] })).toEqual({
      written: 4,
      undecided: 2,
      notRead: [filesNotRead],
      withoutFiles: [ofShop],
    });
  });

  it.each([
    { what: "a project file could not be read", projects: [shop], hasProjectNotRead: true, left: [ofShop] },
    { what: "there is no project", projects: [], left: [] },
  ])("is every pattern of the policy with no file when $what", async ({ left, ...read }) => {
    const app = trunksOf({ shop: [["checks/judge.ts"]] });
    const found = await findSettingsWithoutFiles(app, { policy: judgedBy("proofs/**"), ...read });
    expect(found).toMatchObject({ undecided: 1, notRead: [], withoutFiles: left });
  });

  it("is where files moved when the history cannot be read, and the pattern is answered without it", async () => {
    const { workspaces } = trunksOf({ shop: [["README.md"]] });
    const withoutHistory: FilesAndMovesOfTrunk = {
      ...workspaces,
      listMovesOldestFirst: async () => {
        throw new Error("no history");
      },
    };
    const installed = { policy: judgedBy("checks/**"), projects: [SHOP] };
    expect(await findSettingsWithoutFiles({ workspaces: withoutHistory }, installed)).toEqual({
      written: 1,
      undecided: 0,
      notRead: [{ project: "shop", part: "history", why: "no history" }],
      withoutFiles: [ofJudges("checks/**")],
    });
  });
});
