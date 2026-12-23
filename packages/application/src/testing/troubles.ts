import type { Troubles } from "../troubles.ts";

/** Troubles that are only written down: every telling, in order, as it was told. */
export class RecordedTroubles implements Troubles {
  readonly told: { readonly about: string; readonly wrong: readonly string[] }[] = [];

  tell(about: string, wrong: readonly string[]): void {
    this.told.push({ about, wrong });
  }
}
