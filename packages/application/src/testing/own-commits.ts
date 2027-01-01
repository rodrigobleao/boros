import type { CommitId, StreamId } from "@boros/kernel";
import { expect } from "vitest";
import type { PlaceForStream } from "../merge/way-onto-trunk.ts";
import { first, STARTING_FILES, sealed, second, type WorkspacesUnderTest } from "./workspaces-under-test.ts";

const FILES_READ = ["README.md", "prices.txt", "model.txt", "endpoint.txt", "notes.txt", "loose.txt"];
const NOT_THERE = Object.fromEntries(FILES_READ.map((file) => [file, undefined]));

export const ON_TRUNK: PlaceForStream = { kind: "trunk" };

export function onCommit(commit: CommitId): PlaceForStream {
  return { kind: "commit", commit };
}

export function filesOfStream(files: Readonly<Record<string, string>>) {
  return { ...NOT_THERE, ...STARTING_FILES, ...files };
}

export async function readStreamWithFiles(under: WorkspacesUnderTest, stream: StreamId) {
  const { path } = await under.workspaces.locate(under.project, stream);
  const files: Record<string, string | undefined> = {};
  for (const file of FILES_READ) files[file] = await under.read(path, file);
  return { path, head: await under.workspaces.streamHead(under.project, stream), files };
}

export async function askTwiceToPutOwnCommits(
  under: WorkspacesUnderTest,
  stream: StreamId,
  verified: CommitId,
  place: PlaceForStream,
) {
  const trunk = await under.trunk();
  const outcome = await under.workspaces.putOwnCommitsOnTopOf(under.project, stream, verified, place);
  const after = await readStreamWithFiles(under, stream);

  const again = await under.workspaces.putOwnCommitsOnTopOf(under.project, stream, verified, place);
  expect(again).toStrictEqual(outcome);
  expect(await readStreamWithFiles(under, stream)).toEqual(after);
  expect(await under.trunk()).toBe(trunk);
  return { outcome, ...after };
}

export async function sealTwoStreams(under: WorkspacesUnderTest) {
  const other = await sealed(under, first, { "model.txt": "a book\n" });
  await sealed(under, second, { "endpoint.txt": "GET /books\n" }, 1);
  const verified = await sealed(under, second, { "notes.txt": "one\n" }, 2);
  return { other, verified };
}
