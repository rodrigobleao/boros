import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FakeCall } from "@boros/issues-github/testing";
import { commitAt, createRemote, createRepository, pushedElsewhere } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answerChecksOfCommitsHeldAt } from "./forge-checks.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "boros-forge-checks-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function getting(path: string): FakeCall {
  return { method: "GET", path, headers: {}, body: "" };
}

const checksOf = (commit: string) => getting(`/repos/acme/shop/commits/${commit}/check-runs?per_page=100`);

describe("the checks of a server that plays GitHub over a remote", () => {
  it("are run once for each commit that the remote holds, whose run is the same however often it is read", async () => {
    const repository = await createRepository(folder, { "README.md": "A shop.\n" });
    const remote = await createRemote(folder, repository);
    const first = await commitAt(remote, "main");
    const second = await pushedElsewhere(folder, remote, "model.txt", "a book\n");
    const concluded: string[] = [];
    const conclusions = ["failure", "success"];
    const answer = answerChecksOfCommitsHeldAt(remote, (commit) => {
      concluded.push(commit);
      return conclusions[concluded.length - 1] ?? "none was left";
    });

    const listed = (id: number, conclusion: string) => ({
      status: 200,
      body: { check_runs: [{ id, name: "verify", status: "completed", conclusion }] },
    });
    expect(answer(checksOf(first))).toEqual(listed(1, "failure"));
    expect(answer(checksOf(first))).toEqual(listed(1, "failure"));
    expect(answer(checksOf(second))).toEqual(listed(2, "success"));
    expect(answer(checksOf(first))).toEqual(listed(1, "failure"));
    expect(answer(checksOf(second))).toEqual(listed(2, "success"));
    expect(concluded).toEqual([first, second]);
  });

  it("are unknown, with no conclusion used, for a commit until the remote is sent it", async () => {
    const repository = await createRepository(folder, { "README.md": "A shop.\n" });
    const remote = await createRemote(folder, repository);
    const commit = await pushedElsewhere(folder, repository, "model.txt", "a book\n");
    const concluded: string[] = [];
    const answer = answerChecksOfCommitsHeldAt(remote, (each) => {
      concluded.push(each);
      return "success";
    });

    const unknown = { status: 422, body: { message: `No commit found for SHA: ${commit}` } };
    expect(answer(checksOf(commit))).toEqual(unknown);
    expect(answer(checksOf(commit))).toEqual(unknown);
    expect(concluded).toEqual([]);

    const branch = `${commit}:refs/heads/boros/checks/books`;
    execFileSync("git", ["-C", repository, "push", "--quiet", remote, branch], { stdio: "pipe" });
    expect(answer(checksOf(commit))).toMatchObject({ status: 200 });
    expect(concluded).toEqual([commit]);
  });

  it("say nothing of a call that asks for no checks", () => {
    const answer = answerChecksOfCommitsHeldAt(folder, () => "success");
    expect(answer(getting("/repos/acme/shop/pulls"))).toBeUndefined();
  });
});
