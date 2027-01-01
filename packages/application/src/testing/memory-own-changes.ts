import type { CommitId, StreamId } from "@boros/kernel";
import type { Candidate } from "../gates/candidate.ts";
import type { Workspaces } from "../ports.ts";
import { listLinesWithMarks } from "./line-diff.ts";
import type { HeadsOfOwnWork } from "./memory-own-commits.ts";
import { changeBetween, type Files, type MemoryRepository, said } from "./memory-repository.ts";

const NO_FILE = "/dev/null";

function describeLinesOfSide(count: number): string {
  return count === 0 ? "0,0" : `1,${count}`;
}

function describePatchBetweenFiles(before: Files, after: Files): string {
  const patches = changeBetween(before, after).paths.map((path) => {
    const lines = listLinesWithMarks(said(before, path), said(after, path));
    const countBefore = lines.filter((line) => !line.startsWith("+")).length;
    const countAfter = lines.filter((line) => !line.startsWith("-")).length;
    return [
      `diff --git a/${path} b/${path}`,
      `--- ${before.has(path) ? `a/${path}` : NO_FILE}`,
      `+++ ${after.has(path) ? `b/${path}` : NO_FILE}`,
      `@@ -${describeLinesOfSide(countBefore)} +${describeLinesOfSide(countAfter)} @@`,
      ...lines,
      "",
    ].join("\n");
  });
  return patches.join("");
}

type FindHeadsOfStream = (stream: StreamId) => HeadsOfOwnWork;

export class MemoryOwnChanges {
  private readonly patches = new Map<string, string>();
  private readonly repository: MemoryRepository;
  private readonly findHeadsOfStream: FindHeadsOfStream;

  constructor(repository: MemoryRepository, findHeadsOfStream: FindHeadsOfStream) {
    this.repository = repository;
    this.findHeadsOfStream = findHeadsOfStream;
  }

  private findCommitUnder(stream: StreamId, candidate: CommitId): CommitId {
    const places = [...this.findHeadsOfStream(stream).values()];
    const placesOnOthers = places.flatMap((place) => (place ? [place.under] : []));
    return this.repository.findNewestCommitUnder(candidate, placesOnOthers);
  }

  added: Workspaces["added"] = async (_, stream, candidate) =>
    this.repository.addedSince(this.findCommitUnder(stream, candidate), candidate);

  writePatch(stream: StreamId, candidate: Candidate): Candidate {
    const before = this.repository.filesOf(this.findCommitUnder(stream, candidate.commit));
    const after = this.repository.filesOf(candidate.commit);
    this.patches.set(candidate.patch, describePatchBetweenFiles(before, after));
    return candidate;
  }

  readPatch(patch: string): string {
    const written = this.patches.get(patch);
    if (written === undefined) throw new Error(`No patch was written at ${patch}.`);
    return written;
  }
}
