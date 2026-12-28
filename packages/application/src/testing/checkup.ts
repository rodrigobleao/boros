import type { Examinable, Finding, Installed } from "../installation/checkup.ts";

/** A part that finds what a test says, whatever the installation, and notes what it was asked to look at. */
export function partThatFinds(
  about: string,
  findings: readonly Finding[],
): Examinable & { readonly asked: Installed[] } {
  const asked: Installed[] = [];
  return {
    about,
    asked,
    examine: async (installed) => {
      asked.push(installed);
      return [...findings];
    },
  };
}

/** A part whose look fails, with what a test says it throws. */
export function partThatFails(about: string, thrown: unknown): Examinable {
  return {
    about,
    examine: () => Promise.reject(thrown),
  };
}
