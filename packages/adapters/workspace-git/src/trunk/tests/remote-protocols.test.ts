import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitCheckup } from "../../checkup.ts";
import { type GitResult, git, gitOutput } from "../../shared/git.ts";
import { commitAt, createRemote, createRepository, pushedElsewhere } from "../../testing/index.ts";
import type { Retries } from "../rebase.ts";
import { followRemote, protocolOfAddress, pushToRemote } from "../remote.ts";

const root = mkdtempSync(join(tmpdir(), "boros-remote-protocols-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ONE_TRY: Retries = { pausesMs: [], pause: async () => {} };
const HTTPS_ADDRESS = "https://example.test/acme/shop.git";
const REFUSED = /fatal: .*'ext'/;

let cases = 0;
let folder: string;
let repository: string;
let folderAddress: string;
let marker: string;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  repository = await createRepository(folder, { "README.md": "A shop.\n" });
  folderAddress = await createRemote(folder, repository);
  marker = join(folder, "ran");
});

const remoteAt = (url: string) => ({ url, branch: "main", credentials: undefined });

async function fetchFrom(url: string): Promise<string> {
  const read = followRemote(repository, "main", remoteAt(url), ONE_TRY);
  return read.then(
    () => "",
    (failure: unknown) => String(failure),
  );
}

async function pushTo(url: string): Promise<string> {
  const sent: GitResult = await pushToRemote(repository, await commitAt(repository, "main"), remoteAt(url));
  return sent.ok ? "" : sent.output;
}

async function lookFromInsideTheRepository(url: string): Promise<string> {
  const project = ProjectConfigSchema.parse({
    id: "shop",
    organization: "acme",
    repository,
    remote: { url },
  });
  const inside = new GitCheckup((args, reach) => git(repository, args, undefined, reach));
  const found = (await inside.examine({ projects: [project] })).find(({ name }) => name === "remote");
  return found?.status === "ok" ? "" : (found?.said ?? "nothing was said");
}

async function putAProgramInPlaceOf(url: string): Promise<void> {
  const program = join(folder, "program.sh");
  writeFileSync(program, `#!/bin/sh\necho ran >> '${marker}'\n`, { mode: 0o755 });
  await gitOutput(repository, ["config", `url.ext::${program}.insteadOf`, url]);
  await gitOutput(repository, ["config", "protocol.ext.allow", "always"]);
  await git(repository, ["ls-remote", "--", url]);
  if (!existsSync(marker)) throw new Error("The program did not run: the marker would prove nothing.");
  rmSync(marker);
}

describe("a call that reaches a remote", () => {
  it("fetches from a folder, sends to it and lists it, by its path and by its address", async () => {
    for (const [index, url] of [folderAddress, `file://${folderAddress}`].entries()) {
      const theirs = await pushedElsewhere(folder, folderAddress, `notes-${index}.txt`, "from the owner");
      expect(await fetchFrom(url)).toBe("");
      expect(await commitAt(repository, "main")).toBe(theirs);

      const ours = await pushedElsewhere(folder, repository, `stock-${index}.txt`, "3\n");
      expect(await pushTo(url)).toBe("");
      expect(await commitAt(folderAddress, "main")).toBe(ours);
      expect(await lookFromInsideTheRepository(url)).toBe("");
    }
  });
});

describe.each([
  ["a fetch", fetchFrom],
  ["a push", pushTo],
  ["the listing of the look", lookFromInsideTheRepository],
])("the remote of %s", (_call, reach) => {
  it("is reached by the protocol of its own address, and by no other that the repository puts in its place and allows", async () => {
    for (const url of [folderAddress, HTTPS_ADDRESS]) {
      await putAProgramInPlaceOf(url);
      expect(await reach(url)).toMatch(REFUSED);
      expect(existsSync(marker)).toBe(false);
    }
  });
});

describe("the protocol that an address may use", () => {
  it.each([
    [HTTPS_ADDRESS, "https"],
    ["http://127.0.0.1:8080/shop.git", "http"],
    ["ssh://git@example.test/acme/shop.git", "ssh"],
    ["git@example.test:acme/shop.git", "ssh"],
    ["example.test:shop.git", "ssh"],
    ["git@example.test::shop.git", "ssh"],
    ["file:///srv/shop.git", "file"],
    ["/srv/shop.git", "file"],
    ["/srv/shop:old.git", "file"],
    ["srv/shop:old.git", "file"],
    ["/srv/ext::shop.git", "file"],
    ["/srv/https://shop.git", "file"],
    [":shop.git", "file"],
    ["--upload-pack=touch /srv/ran", "file"],
    ["-oProxyCommand=touch:ran", "file"],
  ])("is the one of its form: %s", (address, protocol) => {
    expect(protocolOfAddress(address)).toBe(protocol);
  });

  it.each([
    "ext::sh -c 'touch ran'",
    "my-tool+2.0::shop",
    "https::http://example.test/shop.git",
    "git://example.test/shop.git",
    "git+ssh://example.test/shop.git",
    "HTTPS://example.test/shop.git",
  ])("is none for an address that names a helper, or a scheme that boros does not know: %s", (address) => {
    expect(protocolOfAddress(address)).toBe("");
  });

  it("is none for a helper, which runs no program even when the repository allows it", async () => {
    await putAProgramInPlaceOf(HTTPS_ADDRESS);
    expect(await fetchFrom(`ext::${join(folder, "program.sh")}`)).toMatch(REFUSED);
    expect(existsSync(marker)).toBe(false);
  });
});
