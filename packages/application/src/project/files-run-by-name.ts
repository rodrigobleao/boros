import type { GateSpec } from "./project.ts";

const START_OF_PATH_IN_WORKING_FOLDER = "./";

function listFilesNamedByCommand(command: readonly string[]): string[] {
  const words = command.filter((word, index) => index > 0 || word.includes("/"));
  return words.map((word) =>
    word.startsWith(START_OF_PATH_IN_WORKING_FOLDER)
      ? word.slice(START_OF_PATH_IN_WORKING_FOLDER.length)
      : word,
  );
}

export function listFilesRunByName(gates: readonly Pick<GateSpec, "command">[]): string[] {
  return gates.flatMap(({ command }) => listFilesNamedByCommand(command));
}
