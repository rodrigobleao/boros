import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type PlaceForStream, ProjectConfigSchema } from "@boros/application";
import { type CommitId, type StreamId, StreamIdSchema } from "@boros/kernel";
import { GitWorkspaces } from "../git-workspaces.ts";
import { gitOutput } from "../shared/git.ts";
import { createRepository } from "./index.ts";

export const first: StreamId = StreamIdSchema.parse("stream-1");
export const second: StreamId = StreamIdSchema.parse("stream-2");
export const third: StreamId = StreamIdSchema.parse("stream-3");
export const BRANCH_OF_SECOND = `refs/heads/boros/${second}`;
export const HEADS_OF_SECOND = `refs/boros/own-work/boros/${second}`;
export const TRUNK = "refs/heads/main";
export const ON_TRUNK: PlaceForStream = { kind: "trunk" };

const STARTING_FILES = {
  "README.md": "A shop.\n",
  "prices.txt": "10\n",
  "notes.txt": "one\n",
  "catalogue.txt": "the first book\na map\na globe\nan atlas\nthe last book\n",
  ".gitattributes": "prices.txt merge=union\n",
};

type FilesOfStep = Readonly<Record<string, string | undefined>>;

export function onCommit(commit: CommitId): PlaceForStream {
  return { kind: "commit", commit };
}

export async function openShopOfStreams(folder: string) {
  const repository = await createRepository(folder, STARTING_FILES);
  const project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  const nextBoros = () =>
    new GitWorkspaces(join(folder, "workspaces"), { pausesMs: [0], pause: async () => {} });
  const workspaces = nextBoros();

  const sealStep = async (stream: StreamId, files: FilesOfStep, step = 0): Promise<CommitId> => {
    const { path } = await workspaces.reopen(project, stream);
    for (const [name, text] of Object.entries(files)) {
      if (text === undefined) rmSync(join(path, name));
      else writeFileSync(join(path, name), text);
    }
    const label = { ask: step + 1, step, attempt: 1, title: `Do the step ${step}` };
    return workspaces.seal(project, stream, label);
  };

  const putSecond = (verified: CommitId, place: PlaceForStream, boros = workspaces) =>
    boros.putOwnCommitsOnTopOf(project, second, verified, place);

  const headOfSecond = () => workspaces.streamHead(project, second);

  const putSecondOnFirst = async () => {
    const other = await sealStep(first, { "model.txt": "a book\n" });
    const verified = await sealStep(second, { "endpoint.txt": "GET /books\n" });
    const last = await sealStep(third, { "prices.txt": "12\n" });
    await putSecond(verified, onCommit(other));
    return { other, verified, last, placed: await headOfSecond() };
  };

  const putThreeTogether = async () => {
    const ofFirst = await sealStep(first, { "model.txt": "a book\n" });
    const ownOfSecond = await sealStep(second, { "endpoint.txt": "GET /books\n" });
    const ownOfThird = await sealStep(third, { "prices.txt": "12\n" });
    await putSecond(ownOfSecond, onCommit(ofFirst));
    const ofSecond = await headOfSecond();
    await workspaces.putOwnCommitsOnTopOf(project, third, ownOfThird, onCommit(ofSecond));
    const ofThird = await workspaces.streamHead(project, third);
    return { ofFirst, ownOfSecond, ofSecond, ownOfThird, ofThird };
  };

  return {
    folder,
    project,
    workspaces,
    nextBoros,
    sealStep,
    putSecond,
    headOfSecond,
    putSecondOnFirst,
    putThreeTogether,
    takeSecondBack: (boros = workspaces) => boros.takeBackToOwnCommits(project, second),
    git: (args: readonly string[]) => gitOutput(repository, args),
  };
}

export type ShopOfStreams = Awaited<ReturnType<typeof openShopOfStreams>>;
