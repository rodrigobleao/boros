import type { CommitId } from "@boros/kernel";
import type { CodeOfBoros, PathsChangedInBoros } from "../installation/code-of-boros.ts";
import { changeBetween, MemoryRepository } from "./memory-repository.ts";

type AskedOfCode = { readonly stoppedUnder: CommitId; readonly running: CommitId };

export class FakeCodeOfBoros implements CodeOfBoros {
  readonly asked: AskedOfCode[] = [];
  failing: string | undefined;
  onAsk: () => Promise<unknown> = async () => {};
  private readonly repository = new MemoryRepository();

  commit(files: Readonly<Record<string, string>>, parent?: CommitId): CommitId {
    return this.repository.commit(new Map(Object.entries(files)), parent);
  }

  async pathsChangedInBoros(stoppedUnder: CommitId, running: CommitId): Promise<PathsChangedInBoros> {
    this.asked.push({ stoppedUnder, running });
    await this.onAsk();
    if (this.failing !== undefined) throw new Error(this.failing);
    const { repository } = this;
    const areBothKnown = repository.isKnown(stoppedUnder) && repository.isKnown(running);
    if (!areBothKnown || !repository.isAncestor(stoppedUnder, running)) return { kind: "cannot_tell" };
    const { paths } = changeBetween(repository.filesOf(stoppedUnder), repository.filesOf(running));
    return { kind: "told", paths };
  }
}
