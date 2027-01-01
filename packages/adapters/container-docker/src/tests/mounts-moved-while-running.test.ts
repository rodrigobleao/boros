import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "@boros/jobs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { replaceByLinkTo } from "../testing/changed-folders.ts";
import { type Harness, harness, until } from "../testing/harness.ts";

let bench: Harness;
let started: string;
let mayEnd: string;
beforeEach(() => {
  bench = harness();
  started = join(bench.root, "started.txt");
  mayEnd = join(bench.root, "may-end");
  const programs = join(bench.root, "programs");
  mkdirSync(programs);
  const playedDocker = [
    "#!/bin/sh",
    '[ "$1" = run ] || exit 0',
    `echo started >> '${started}'`,
    `until [ -e '${mayEnd}' ]; do sleep 0.05; done`,
    "exit 3",
  ];
  writeFileSync(join(programs, "docker"), `${playedDocker.join("\n")}\n`, { mode: 0o755 });
  vi.stubEnv("PATH", `${programs}:${process.env["PATH"] ?? ""}`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  bench.remove();
});

it("waits for a command that was running when the folder of its files became a link, and starts no other", async () => {
  const { dir, ended } = bench.started("true");
  await until(() => existsSync(started));
  replaceByLinkTo(bench.root, bench.tree);

  const again = runCommand(dir, bench.holdScript("true", {}, dir), 50);
  writeFileSync(mayEnd, "");

  expect(await again).toMatchObject({ exitCode: 3, timedOut: false });
  expect(await ended).toMatchObject({ exitCode: 3, timedOut: false });
  expect(readFileSync(started, "utf8")).toBe("started\n");
});
