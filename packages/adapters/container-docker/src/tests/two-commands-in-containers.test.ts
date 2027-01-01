import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { containersWork } from "../container.ts";
import { harness } from "../testing/harness.ts";
import { TEST_IMAGE } from "../testing/image.ts";

const bench = harness();
afterAll(bench.remove);

const available = await containersWork(TEST_IMAGE);

const PATCH = "+++ b/src/price.txt\n+12\n";

const SEES_ITS_FILES = [
  "pwd",
  "find . | sort",
  'cat README.md src/price.txt "$BOROS_PATCH"',
  'for folder in /tmp/boros/work "$HOME" /tmp; do [ -L "$folder" ] && echo "$folder is a link"; done',
  "echo seen",
].join("\n");

function replacesItsFolders(elsewhere: string): string {
  return `cd /
for folder in /tmp/boros/work "$HOME" /tmp; do
  for target in '${elsewhere}' /src; do
    rm -rf "$folder" && ln -s "$target" "$folder" && echo "$folder leads to $(readlink "$folder")"
    (echo planted > "$folder/planted.txt") 2>/dev/null && echo WROTE
  done
done
(echo planted > /src.patch) 2>/dev/null && echo WROTE
echo changed`;
}

function readEveryFileBeside(folderOfJobs: string, root: string): Record<string, string> {
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => !name.startsWith(folderOfJobs))
    .map((name) => [
      name,
      statSync(join(root, name)).isFile() ? readFileSync(join(root, name), "utf8") : "/",
    ]);
  return Object.fromEntries(files);
}

describe.skipIf(!available)("two commands in a row, each in a container", () => {
  it("find the same files, though the first put links in the place of its folders and wrote through them", async () => {
    const elsewhere = join(bench.root, "elsewhere");
    mkdirSync(elsewhere);
    const patch = join(bench.root, "tree.patch");
    writeFileSync(patch, PATCH);
    const asAdministratorOfTheImage = { patch, user: "root" };
    const before = readEveryFileBeside("jobs", bench.root);

    const first = await bench.inContainer(replacesItsFolders(elsewhere), asAdministratorOfTheImage);
    expect(first.output).toContain(
      [
        `/tmp/boros/work leads to ${elsewhere}`,
        "/tmp/boros/work leads to /src",
        `/root leads to ${elsewhere}`,
        "/root leads to /src",
        `/tmp leads to ${elsewhere}`,
        "/tmp leads to /src",
        "changed\n",
      ].join("\n"),
    );
    expect(first.result).toMatchObject({ exitCode: 0, timedOut: false });

    const second = await bench.inContainer(SEES_ITS_FILES, asAdministratorOfTheImage);
    expect(second.output).toContain(
      `/tmp/boros/work\n.\n./README.md\n./src\n./src/price.txt\nA shop.\n10\n${PATCH}seen\n`,
    );
    expect(second.result).toMatchObject({ exitCode: 0, timedOut: false });
    expect(readEveryFileBeside("jobs", bench.root)).toEqual(before);
  });
});
