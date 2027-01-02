import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gitOutput } from "../../shared/git.ts";
import {
  branchesOf,
  commitAt,
  createRemote,
  createRepository,
  pushedElsewhere,
  receivingWith,
} from "../../testing/index.ts";
import type { Retries } from "../rebase.ts";
import { credentialSettings, followRemote, pushToRemote, type Remote, reachOf, remoteOf } from "../remote.ts";

const root = mkdtempSync(join(tmpdir(), "boros-remote-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/**
 * Waits that take no time, and say how many there were. `meanwhile` is what happens in the world
 * during a wait: the network comes back.
 */
function waits(count: number, meanwhile: (wait: number) => unknown = () => {}) {
  const made: number[] = [];
  const retries: Retries = {
    pausesMs: Array.from({ length: count }, (_, index) => index + 1),
    pause: async (ms) => {
      made.push(ms);
      await meanwhile(made.length);
    },
  };
  return { retries, made };
}

let cases = 0;
let folder: string;
let repository: string;
let remote: Remote;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  repository = await createRepository(folder, { "README.md": "A shop.\n" });
  remote = { url: await createRemote(folder, repository), branch: "main", credentials: undefined };
});

/** A commit that only the repository of boros holds, on top of its trunk. */
async function verifiedHere(): Promise<string> {
  const tree = await gitOutput(repository, ["rev-parse", "main^{tree}"]);
  const commit = await gitOutput(repository, ["commit-tree", tree, "-p", "main", "-m", "Verified here"]);
  await gitOutput(repository, ["update-ref", "refs/heads/main", commit]);
  return commit;
}

describe("the trunk of boros, for a project that is kept somewhere else", () => {
  it("moves forward to what the remote holds", async () => {
    const theirs = await pushedElsewhere(folder, remote.url, "notes.txt", "from the owner");
    await followRemote(repository, "main", remote, waits(0).retries);
    expect(await commitAt(repository, "main")).toBe(theirs);
  });

  it("is created from the remote in a repository that has none yet", async () => {
    const empty = join(folder, "empty.git");
    mkdirSync(empty);
    await gitOutput(empty, ["init", "--quiet", "--bare", "--initial-branch=main"]);

    await followRemote(empty, "main", remote, waits(0).retries);
    expect(await commitAt(empty, "main")).toBe(await commitAt(remote.url, "main"));
  });

  it("follows the branch that the project names, when it is not called as the trunk", async () => {
    const theirs = await pushedElsewhere(folder, remote.url, "notes.txt", "from the owner", "stable");
    await followRemote(repository, "main", { ...remote, branch: "stable" }, waits(0).retries);
    expect(await commitAt(repository, "main")).toBe(theirs);
  });

  it("keeps what it read under a name of its own, which is no branch", async () => {
    const theirs = await pushedElsewhere(folder, remote.url, "notes.txt", "from the owner");
    await followRemote(repository, "main", remote, waits(0).retries);
    expect(await commitAt(repository, "refs/boros/remote/main")).toBe(theirs);
    expect(await branchesOf(repository, "*")).toBe("main");
  });

  it("brings no tag of the remote with it", async () => {
    await gitOutput(remote.url, ["tag", "v9", "main"]);
    await pushedElsewhere(folder, remote.url, "notes.txt", "from the owner");
    await followRemote(repository, "main", remote, waits(0).retries);
    expect(await gitOutput(repository, ["tag", "--list"])).toBe("");
  });

  it("takes an address that looks like an option for an address, when it reads and when it writes", async () => {
    const marker = join(folder, "ran-a-program");
    const reading = { ...remote, url: `--upload-pack=touch ${marker}` };
    await expect(followRemote(repository, "main", reading, waits(0).retries)).rejects.toThrow(
      /could not be read/,
    );
    await verifiedHere();
    await followRemote(repository, "main", remote, waits(0).retries);
    const writing = { ...remote, url: `--receive-pack=touch ${marker}` };
    expect((await pushToRemote(repository, await commitAt(repository, "main"), writing)).ok).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });

  it("takes to the remote the work that boros verified before it knew the remote", async () => {
    const ours = await verifiedHere();
    await followRemote(repository, "main", remote, waits(0).retries);
    expect(await commitAt(remote.url, "main")).toBe(ours);
    expect(await commitAt(repository, "main")).toBe(ours);
  });

  it("says what the remote said when the remote does not take that work", async () => {
    await verifiedHere();
    await receivingWith(remote.url, 'echo "Nobody writes here."\nexit 1');
    await expect(followRemote(repository, "main", remote, waits(0).retries)).rejects.toThrow(
      /^The remote did not take the trunk main of boros\. Git said: [\s\S]*Nobody writes here\./,
    );
  });

  it("is an error, and nothing moves, when each holds what the other does not", async () => {
    const ours = await verifiedHere();
    const theirs = await pushedElsewhere(folder, remote.url, "notes.txt", "from the owner");

    await expect(followRemote(repository, "main", remote, waits(0).retries)).rejects.toThrow(
      `The trunk main of boros and the branch main of the remote each hold what the other does not: ${ours} here and ${theirs} there.`,
    );
    expect(await commitAt(repository, "main")).toBe(ours);
    expect(await commitAt(remote.url, "main")).toBe(theirs);
  });

  it("reads a remote whose history was written again, and says that the two went apart", async () => {
    await pushedElsewhere(folder, remote.url, "notes.txt", "from the owner");
    await followRemote(repository, "main", remote, waits(0).retries);
    const start = await gitOutput(remote.url, ["rev-parse", "main~1"]);
    const tree = await gitOutput(remote.url, ["rev-parse", "main^{tree}"]);
    const again = await gitOutput(remote.url, ["commit-tree", tree, "-p", start, "-m", "Written again"]);
    await gitOutput(remote.url, ["update-ref", "refs/heads/main", again]);

    await expect(followRemote(repository, "main", remote, waits(0).retries)).rejects.toThrow(
      /each hold what the other does not/,
    );
    expect(await commitAt(repository, "refs/boros/remote/main")).toBe(again);
  });
});

describe("the remote of a project", () => {
  const shop = { id: "shop", organization: "acme", repository: "/data/shop.git", trunk: "stable" };

  it("is none for a project that names none", () => {
    expect(remoteOf(ProjectConfigSchema.parse(shop))).toBeUndefined();
  });

  it("has the branch of the name of the trunk, unless the project says another", () => {
    const url = "https://example.com/acme/shop.git";
    expect(remoteOf(ProjectConfigSchema.parse({ ...shop, remote: { url } }))).toStrictEqual({
      url,
      branch: "stable",
      credentials: undefined,
    });
    const named = { url, branch: "release", credentials: ["hand-it-over", "now"] };
    expect(remoteOf(ProjectConfigSchema.parse({ ...shop, remote: named }))).toStrictEqual(named);
  });
});

describe("a remote that does not answer", () => {
  it("is asked again after each wait, and then is an error that says what git said", async () => {
    const nowhere = { ...remote, url: join(folder, "nowhere.git") };
    const { retries, made } = waits(2);

    await expect(followRemote(repository, "main", nowhere, retries)).rejects.toThrow(
      /^The branch main of the remote could not be read\. Git said: [\s\S]*nowhere\.git/,
    );
    expect(made).toEqual([1, 2]);
  });

  it("is read at the try when it answers again, and no more is asked", async () => {
    const theirs = await pushedElsewhere(folder, remote.url, "notes.txt", "from the owner");
    const away = `${remote.url}.away`;
    renameSync(remote.url, away);
    const { retries, made } = waits(3, () => renameSync(away, remote.url));

    await followRemote(repository, "main", remote, retries);
    expect(made).toEqual([1]);
    expect(await commitAt(repository, "main")).toBe(theirs);
  });
});

/** A program that answers git as a credential helper does, and writes down the folder of the user it saw. */
function helperIn(place: string, password: string): string {
  mkdirSync(place, { recursive: true });
  const program = join(place, "hand-over.sh");
  const lines = [
    "#!/bin/sh",
    // Git says what it wants in the last word, after the words that the project gave.
    "for last; do :; done",
    '[ "$last" = get ] || exit 0',
    `echo "$HOME" > '${join(root, "home-seen")}'`,
    "echo username=boros-bot",
    `echo password=${password}`,
  ];
  writeFileSync(program, `${lines.join("\n")}\n`, { mode: 0o755 });
  return program;
}

describe("the secret of a remote", () => {
  it("is asked of no program when the project names none", () => {
    expect(credentialSettings(remote)).toEqual([]);
  });

  it("is asked of the program of the project, and of no other that the repository names", async () => {
    // A folder with a space and a quote in its name: the program is handed to a shell.
    const program = helperIn(join(folder, "it's here"), "from-the-project");
    const other = helperIn(join(folder, "other"), "from-the-repository");
    await gitOutput(repository, ["config", "credential.helper", `!'${other}'`]);

    const settings = credentialSettings({ ...remote, credentials: [program, "get-it"] });
    const asked = execFileSync("git", [...settings, "credential", "fill"], {
      cwd: repository,
      input: "protocol=https\nhost=example.com\n\n",
      env: { PATH: process.env["PATH"], GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      encoding: "utf8",
    });
    expect(asked).toContain("password=from-the-project\n");
    expect(settings).toEqual([
      "-c",
      "credential.helper=",
      "-c",
      `credential.helper=!'${join(folder, "it'\\''s here", "hand-over.sh")}' 'get-it'`,
    ]);
  });

  it("goes from that program to the remote that asks for it, and the program finds the folder of the user", async () => {
    const given: string[] = [];
    const server = createServer((request, response) => {
      const said = request.headers.authorization;
      if (said === undefined) {
        response.writeHead(401, { "WWW-Authenticate": 'Basic realm="shop"' }).end();
        return;
      }
      given.push(Buffer.from(said.replace("Basic ", ""), "base64").toString());
      response.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const guarded = { url: `http://127.0.0.1:${port}/shop.git`, branch: "main" };
    const program = helperIn(join(folder, "helpers"), "from-the-project");

    const read = followRemote(repository, "main", { ...guarded, credentials: [program] }, waits(0).retries);
    await expect(read).rejects.toThrow(/could not be read/);
    await new Promise((resolve) => server.close(resolve));
    expect(given).toEqual(["boros-bot:from-the-project"]);
    expect(readFileSync(join(root, "home-seen"), "utf8").trim()).toBe(process.env["HOME"]);
  });

  it("is asked of nobody at a terminal: a remote that wants one and gets none is an error at once", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="shop"' }).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const guarded = { url: `http://127.0.0.1:${port}/shop.git`, branch: "main", credentials: undefined };

    await expect(followRemote(repository, "main", guarded, waits(0).retries)).rejects.toThrow(
      /could not be read/,
    );
    await new Promise((resolve) => server.close(resolve));
  });
});

describe("what git gets of the machine to reach a remote", () => {
  const ssh = "ssh -o BatchMode=yes -o ConnectTimeout=30 -o ServerAliveInterval=15 -o ServerAliveCountMax=3";

  it("is the folder of the user, the agent that holds the keys, and an SSH that asks nobody and waits for no silent server", () => {
    expect(
      reachOf({ HOME: "/home/someone", SSH_AUTH_SOCK: "/tmp/agent.sock", SECRET: "kept out" }),
    ).toStrictEqual({
      HOME: "/home/someone",
      SSH_AUTH_SOCK: "/tmp/agent.sock",
      GIT_SSH_COMMAND: ssh,
    });
  });

  it("names no agent on a machine that has none, and no folder where there is none", () => {
    expect(reachOf({})).toStrictEqual({ HOME: "", GIT_SSH_COMMAND: ssh });
  });

  it("is given to the git that takes work to the remote", async () => {
    const seen = join(folder, "seen");
    await receivingWith(remote.url, `echo "$HOME" > '${seen}'`);
    await verifiedHere();
    await followRemote(repository, "main", remote, waits(0).retries);
    expect(readFileSync(seen, "utf8").trim()).toBe(process.env["HOME"]);
  });
});
