import type { CodeMap } from "@boros/application";

/** Where boros says what went wrong and stopped no work: its error output, one line each time. */
function onErrorOutput(line: string): void {
  process.stderr.write(`${line}\n`);
}

/**
 * The same maker of maps, which also says why when a map cannot be made: one line on the error
 * output, where whoever runs boros reads it. The failure goes on to the application, which plans
 * without the map and has nowhere to say why. A project whose map fails again for the same reason
 * is not said again: once, and not at every planning.
 */
export function sayingWhy(maps: CodeMap, say: (line: string) => void = onErrorOutput): CodeMap {
  const said = new Map<string, string>();
  return {
    async describe(request) {
      try {
        return await maps.describe(request);
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        const line = `boros: the map of the project ${request.project.id} could not be made, and its planner goes without one: ${why}`;
        if (said.get(request.project.id) !== line) say(line);
        said.set(request.project.id, line);
        throw error;
      }
    },
  };
}
