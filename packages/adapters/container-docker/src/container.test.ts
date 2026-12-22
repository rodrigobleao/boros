import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUTPUT_FILE, runCommand } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import { containerFor, containersWork } from "./container.ts";
import { harness, isThere } from "./testing/harness.ts";
import { TEST_IMAGE } from "./testing/image.ts";

/** These tests run real containers. Each one takes about a second. */
const TIMEOUT_MS = 30_000;

const { root, tree, secret, requestFor, newFolder, inContainer, remove } = harness();
afterAll(remove);

/** These tests need Docker and their image. Where either is missing, they have nothing to prove. */
const available = await containersWork(TEST_IMAGE);

describe.skipIf(!available)("a command in a container", () => {
  it(
    "works on the files of the stream, and ends as the command ends",
    async () => {
      const seen = await inContainer("pwd; cat README.md src/price.txt; ls -a");
      expect(seen.result).toEqual({ exitCode: 0, timedOut: false });
      expect(seen.output).toContain("/tmp/boros/work\nA shop.\n10\n");
      expect(seen.output).not.toContain(".git");
      expect((await inContainer("echo expected 2, got 3; exit 7")).result).toEqual({
        exitCode: 7,
        timedOut: false,
      });
      expect(isThere(seen.dir)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "works on a copy: what it writes is gone with it, and the files it was given cannot be written",
    async () => {
      const script = [
        "echo 99 > src/price.txt && echo changed its copy",
        "echo planted > /src/planted.txt 2>/dev/null || echo could not write the files it was given",
        "echo planted > /planted.txt 2>/dev/null || echo could not write the image",
      ].join("; ");
      const { output } = await inContainer(script);
      expect(output).toContain("changed its copy");
      expect(output).toContain("could not write the files it was given");
      expect(output).toContain("could not write the image");
      expect(readFileSync(join(tree, "src", "price.txt"), "utf8")).toBe("10\n");
      expect(existsSync(join(tree, "planted.txt"))).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "sees nothing else of the machine, reaches no network, and is not the administrator",
    async () => {
      const script = [
        `cat ${secret} 2>/dev/null || echo sees no file of the machine`,
        `ls ${process.env["HOME"] ?? "/nowhere"} 2>/dev/null || echo sees no home of the machine`,
        "wget -q -T 5 -O - http://example.com >/dev/null 2>&1 && echo REACHED || echo reaches no network",
        'echo "user $(id -u)"',
        "echo home $HOME",
      ].join("; ");
      const { output } = await inContainer(script);
      expect(output).toContain("sees no file of the machine");
      expect(output).toContain("sees no home of the machine");
      expect(output).toContain("reaches no network");
      expect(output).not.toContain("a key");
      expect(output).not.toMatch(/^user 0$/m);
      // The image does not know the user that runs boros, so it gets a home of its own that it can write.
      expect(output).toContain("home /tmp/boros/home");
    },
    TIMEOUT_MS,
  );

  it(
    "runs as the user that the project names, gets its variables, and none of boros",
    async () => {
      process.env["BOROS_TEST_CANARY"] = "of boros";
      const environment = { STORE_DIR: "/opt/store", WITH_SPACES: "two words; $HOME" };
      const script = 'echo "user $(id -u)"; echo "$STORE_DIR|$WITH_SPACES|canary=$BOROS_TEST_CANARY."';
      const { output } = await inContainer(script, { user: "1234:1234", environment });
      expect(output).toContain("user 1234");
      // A user that the image knows keeps the home that the image gives it.
      const known = await inContainer(
        'echo "home of $(id -un) is $HOME"; touch "$HOME/ok" && echo can write it',
        {
          user: "root",
        },
      );
      expect(known.output).toContain("home of root is /root\ncan write it");
      expect(output).toContain("/opt/store|two words; $HOME|canary=.");
    },
    TIMEOUT_MS,
  );

  it(
    "is told where the change of the stream is, reads it there, and cannot write it",
    async () => {
      const patch = join(root, "stream-1.patch");
      writeFileSync(patch, "+++ b/src/price.txt\n+12\n");
      const script = [
        'echo "it is at $BOROS_PATCH"',
        'cat "$BOROS_PATCH"',
        '(echo planted >> "$BOROS_PATCH") 2>/dev/null || echo could not write the change',
      ].join("; ");
      // A variable of the project by that name does not send the command to another file.
      const { output } = await inContainer(script, { patch, environment: { BOROS_PATCH: "/etc/hostname" } });
      expect(output).toContain("it is at /src.patch\n+++ b/src/price.txt\n+12\ncould not write the change");
      expect(readFileSync(patch, "utf8")).toBe("+++ b/src/price.txt\n+12\n");

      const untold = await inContainer(
        'echo "change=$BOROS_PATCH."; ls /src.patch 2>/dev/null || echo no file',
      );
      expect(untold.output).toContain("change=.\nno file");
    },
    TIMEOUT_MS,
  );

  it(
    "is made ready first by the commands of the project, in the same container, and does not start when one of them fails",
    async () => {
      const prepare = [
        ["sh", "-c", "echo installed > deps.txt"],
        ["sh", "-c", "cat deps.txt"],
      ];
      const ready = await inContainer("echo the gate sees $(cat deps.txt)", { prepare });
      expect(ready.result).toEqual({ exitCode: 0, timedOut: false });
      expect(ready.output).toContain("installed\nthe gate sees installed");

      const broken = [["sh", "-c", "echo the registry is not in the image; exit 3"]];
      const failed = await inContainer("echo THE GATE RAN", { prepare: broken });
      expect(failed.result).toEqual({ exitCode: 3, timedOut: false });
      expect(failed.output).toContain("the registry is not in the image");
      expect(failed.output).not.toContain("THE GATE RAN");
    },
    TIMEOUT_MS,
  );

  it(
    "gets the words of its command as they were given",
    async () => {
      const dir = newFolder();
      const request = requestFor({});
      const spec = {
        program: "printf",
        args: ["%s|", "two words", 'a "quoted" one', "it's", "$HOME;ls"],
        cwd: root,
        env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "" },
        timeoutMs: 20_000,
      };
      await runCommand(dir, containerFor(request)(spec, dir), 50);
      expect(readFileSync(join(dir, OUTPUT_FILE), "utf8")).toBe('two words|a "quoted" one|it\'s|$HOME;ls|');
    },
    TIMEOUT_MS,
  );
});
