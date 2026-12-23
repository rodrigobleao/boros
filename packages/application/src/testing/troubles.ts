import type { Troubles } from "../troubles.ts";

/** How the troubles of a runtime are named, whichever runtime it is. */
const RUNTIME_TROUBLES = "the runtime ";

type Telling = { readonly about: string; readonly wrong: readonly string[] };

/**
 * Troubles that are only written down, each telling in order as it was told. Every run that is
 * started tells of its runtime, so those tellings are kept apart: a case about anything else reads
 * `told` and does not see them.
 */
export class RecordedTroubles implements Troubles {
  /** Every telling about anything but a runtime. */
  readonly told: Telling[] = [];
  /** Every telling about a runtime. */
  readonly ofRuntimes: Telling[] = [];

  tell(about: string, wrong: readonly string[]): void {
    const list = about.startsWith(RUNTIME_TROUBLES) ? this.ofRuntimes : this.told;
    list.push({ about, wrong });
  }
}
