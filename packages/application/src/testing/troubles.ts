import type { Troubles } from "../troubles.ts";

/** How the troubles of a runtime are named, whichever runtime it is. */
const RUNTIME_TROUBLES = "the runtime ";

/** Troubles that are only written down: every telling, in order, as it was told. */
export class RecordedTroubles implements Troubles {
  readonly told: { readonly about: string; readonly wrong: readonly string[] }[] = [];

  tell(about: string, wrong: readonly string[]): void {
    this.told.push({ about, wrong });
  }

  /** Every telling about anything but a runtime, of which every run that is started tells. */
  get besidesRuntimes(): readonly { readonly about: string; readonly wrong: readonly string[] }[] {
    return this.told.filter((told) => !told.about.startsWith(RUNTIME_TROUBLES));
  }
}
