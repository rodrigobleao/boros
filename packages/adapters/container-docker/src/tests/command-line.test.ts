import { describe, expect, it } from "vitest";
import { type ContainerRun, dockerArgsFor, scriptFor } from "../command-line.ts";
import { containerNameOf } from "../container.ts";

const run: ContainerRun = {
  name: "boros-0123456789abcdef",
  image: "node:24-bookworm-slim",
  user: "node",
  tree: "/data/workspaces/.exports/stream-1",
  prepare: [["pnpm", "install", "--offline"]],
  command: ["pnpm", "verify"],
  variables: { STORE_DIR: "/opt/store", TOKEN_OF_NOBODY: "a value that must not be shown" },
};

/** The value that follows an option, for each time the option is given. */
function valuesOf(args: readonly string[], option: string): string[] {
  return args.flatMap((arg, index) => (arg === option ? [args[index + 1] ?? ""] : []));
}

describe("the way Docker is told to run a gate", () => {
  const args = dockerArgsFor(run);

  it("gives the container no network, no way to become more than it is, and an end to a program that multiplies", () => {
    expect(valuesOf(args, "--network")).toEqual(["none"]);
    expect(valuesOf(args, "--cap-drop")).toEqual(["ALL"]);
    expect(valuesOf(args, "--security-opt")).toEqual(["no-new-privileges"]);
    expect(valuesOf(args, "--pids-limit")).toEqual(["4096"]);
    expect(args).not.toContain("--privileged");
  });

  it("gives it nothing of the machine but the files to work on, for reading only", () => {
    expect(valuesOf(args, "--mount")).toEqual([
      "type=bind,source=/data/workspaces/.exports/stream-1,target=/src,readonly",
    ]);
    expect(args.filter((arg) => arg === "--volume" || arg === "-v")).toEqual([]);
  });

  it("gives it the file that says what the stream changes as well, for reading only, when there is one", () => {
    const told = dockerArgsFor({ ...run, patch: "/data/workspaces/.exports/stream-1.patch" });
    expect(valuesOf(told, "--mount")).toEqual([
      "type=bind,source=/data/workspaces/.exports/stream-1,target=/src,readonly",
      "type=bind,source=/data/workspaces/.exports/stream-1.patch,target=/src.patch,readonly",
    ]);
  });

  it("runs it as the user that was named, from an image that is already here, and leaves nothing of it", () => {
    expect(valuesOf(args, "--user")).toEqual(["node"]);
    expect(valuesOf(args, "--pull")).toEqual(["never"]);
    expect(args).toContain("--rm");
    expect(args).toContain("--init");
    expect(args).toContain("--interactive");
    expect(valuesOf(args, "--name")).toEqual(["boros-0123456789abcdef"]);
  });

  it("names the variables of the project and never shows what they hold", () => {
    expect(valuesOf(args, "--env")).toEqual(["STORE_DIR", "TOKEN_OF_NOBODY"]);
    expect(args.join(" ")).not.toContain("a value that must not be shown");
  });

  it("limits memory and processors only when the project says so, and gives no swap on top", () => {
    expect(args).not.toContain("--memory");
    expect(args).not.toContain("--cpus");
    const limited = dockerArgsFor({ ...run, memoryMb: 2_048, cpus: 1.5 });
    expect(valuesOf(limited, "--memory")).toEqual(["2048m"]);
    expect(valuesOf(limited, "--memory-swap")).toEqual(["2048m"]);
    expect(valuesOf(limited, "--cpus")).toEqual(["1.5"]);
  });

  it("puts every option before the image, and after it only the shell and its script", () => {
    const image = args.indexOf("node:24-bookworm-slim");
    expect(args.slice(image + 1, image + 3)).toEqual(["sh", "-c"]);
    expect(args.slice(image + 3)).toEqual([scriptFor(run)]);
    expect(args.slice(0, image).filter((arg) => arg.startsWith("-")).length).toBeGreaterThan(8);
  });
});

describe("the script that the container runs", () => {
  it("copies the files, makes the copy ready, and becomes the command", () => {
    expect(scriptFor(run).split("\n")).toEqual([
      "set -e",
      "mkdir -p /tmp/boros/work /tmp/boros/home",
      '[ -w "$HOME" ] || export HOME=/tmp/boros/home',
      "tar -C /src -cf - . | tar -C /tmp/boros/work -xf -",
      "cd /tmp/boros/work",
      "exec 3<&0",
      "( cat <&3 >/dev/null 2>&1; kill -KILL -1 ) &",
      "'pnpm' 'install' '--offline' </dev/null 3<&-",
      "exec 'pnpm' 'verify' </dev/null 3<&-",
    ]);
  });

  it("gives each word to the command as it is, whatever it holds", () => {
    const script = scriptFor({ prepare: [], command: ["sh", "-c", 'echo "it\'s $HOME; rm -rf /"'] });
    expect(script.split("\n").at(-1)).toBe(
      "exec 'sh' '-c' 'echo \"it'\\''s $HOME; rm -rf /\"' </dev/null 3<&-",
    );
  });
});

describe("the name of the container of a job", () => {
  it("is the same for the same folder, another for another, and a name that Docker takes", () => {
    const name = containerNameOf("/data/evidence/stream-1/effect-1/1-tests");
    expect(containerNameOf("/data/evidence/stream-1/effect-1/1-tests")).toBe(name);
    expect(containerNameOf("/data/evidence/stream-1/effect-1/2-lint")).not.toBe(name);
    expect(name).toMatch(/^boros-[0-9a-f]{24}$/);
  });
});
