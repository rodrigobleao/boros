import type { EffectRef } from "../agent/run-contract.ts";
import type { Work } from "../ports.ts";

export class FakeTemporaryFolders {
  private readonly namesInEach = new Map<string, readonly string[]>();

  folderOf({ stream, id }: EffectRef): string {
    return `memory://temporary/${stream}/${id}`;
  }

  makeEmptyFor(run: EffectRef): void {
    this.namesInEach.set(this.folderOf(run), []);
  }

  namesIn(folder: string): readonly string[] | undefined {
    return this.namesInEach.get(folder);
  }

  leaveFileIn(folder: string, name: string): void {
    const names = this.namesIn(folder);
    if (names === undefined) throw new Error(`There is no folder ${folder}.`);
    this.namesInEach.set(folder, [...names, name]);
  }

  listFolders(): string[] {
    return [...this.namesInEach.keys()];
  }

  removeAllButThoseOf(works: readonly Work[]): void {
    const kept = new Set(works.flatMap(({ kind, ref }) => (kind === "run" ? [this.folderOf(ref)] : [])));
    for (const folder of this.listFolders()) if (!kept.has(folder)) this.namesInEach.delete(folder);
  }

  removeOf(run: EffectRef): void {
    this.namesInEach.delete(this.folderOf(run));
  }
}
