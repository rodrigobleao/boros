import { changed, type Mutant } from "../mutants/mutant.ts";
import { mutantsOf } from "../mutants/mutants.ts";
import { Reader } from "../mutants/source.ts";

/** A wrong change, with the code as it is after it. */
export type Tried = Mutant & { readonly after: string };

/**
 * A value in the middle of a text between backticks, as sample code writes it. Written out in a
 * test, it would look like a value that the test forgot to fill in.
 */
export function value(name: string): string {
  return `\${${name}}`;
}

/**
 * The way to try sample code in a test file. It starts the compiler once, and `close` ends it.
 * The sample is taken for the file `src/x.ts` of a repository.
 */
export function trying() {
  const reader = new Reader();

  /** Every wrong change to some code, or to some of its lines. */
  function tried(code: string, lines?: readonly number[]): Tried[] {
    const every = code.split("\n").map((_, index) => index + 1);
    const found = mutantsOf("src/x.ts", reader.read(code), new Set(lines ?? every));
    return found.map((mutant) => ({ ...mutant, after: changed(code, mutant) }));
  }

  /** The code as it is after each wrong change of one kind, or of every kind. */
  function after(code: string, kind?: Mutant["kind"]): string[] {
    return tried(code)
      .filter((mutant) => kind === undefined || mutant.kind === kind)
      .map((mutant) => mutant.after);
  }

  return { tried, after, close: () => reader.close() };
}
