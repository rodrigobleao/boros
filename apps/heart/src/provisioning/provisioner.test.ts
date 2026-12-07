import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../test/temp";
import { MemoryBackend } from "../core/backend";
import { Db } from "../db/database";
import { GitHub } from "../github/github";
import { PreyService } from "../prey/service";
import { References } from "../project/references";
import { Projects } from "../projects";
import { SettingsStore } from "../settings/store";
import { Provisioner } from "./provisioner";

const brain = join(import.meta.dirname, "../../../../brain");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

afterEach(() => {
  vi.unstubAllEnvs();
});

/**
 * A provisioner on the real GitHub client, with only the repository's creation replaced. Git itself answers the
 * GitHub address from a local bare repository, and no other transport is allowed.
 */
function setup() {
  const root = tempDir("provision");
  const bare = join(root, "demo.git");
  const dev = join(root, "Dev");
  mkdirSync(dev);
  git(root, "init", "-q", "--bare", "-b", "main", bare);
  const gitconfig = join(root, "gitconfig");
  writeFileSync(
    gitconfig,
    `[user]\n\tname = t\n\temail = t@t\n[url "${bare}"]\n\tinsteadOf = https://github.com/me/demo.git\n`,
  );
  vi.stubEnv("GIT_CONFIG_GLOBAL", gitconfig);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_ALLOW_PROTOCOL", "file");

  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(root, "settings.yaml"),
    changelogFile: join(root, "changelog.jsonl"),
  });
  settings.update({ projects: { root: dev } });
  const client = GitHub.withToken("unused");
  vi.spyOn(client, "createPrivateRepo").mockResolvedValue("me/demo");
  const notified: string[] = [];
  const provisioner = new Provisioner({
    projects: new Projects(join(root, "projects.yaml")),
    settings,
    backend: new MemoryBackend(),
    references: new References(join(root, "references")),
    prey: new PreyService({ dir: join(root, "prey"), db: new Db(":memory:"), now: () => new Date() }),
    github: async () => client,
    notify: (event, title) => notified.push(`${event}: ${title}`),
    now: () => new Date(),
  });
  const create = () =>
    provisioner.createProject({
      action: "create_project",
      slug: "demo",
      name: "Demo",
      repos: [{ name: "app", description: "A demo" }],
    });
  return { bare, checkout: join(dev, "demo"), notified, create };
}

describe("createProject", () => {
  it("clones the new repository from https://github.com/<owner>/<repo>.git with the real client", async () => {
    const t = setup();
    await t.create();
    // The configured address, before git rewrites it.
    expect(git(t.checkout, "config", "remote.origin.url").trim()).toBe("https://github.com/me/demo.git");
  });

  it("reports agent files it could not push and still registers the project", async () => {
    const t = setup();
    writeFileSync(join(t.bare, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect((await t.create()).slug).toBe("demo");
    expect(t.notified).toEqual(["heart.problem: Agent files of me/demo were not pushed"]);
  });
});
