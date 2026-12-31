import type { EffectRef } from "../agent/run-contract.ts";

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

  removeOf(run: EffectRef): void {
    this.namesInEach.delete(this.folderOf(run));
  }
}
