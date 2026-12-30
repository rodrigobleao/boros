import type { Files } from "./memory-repository.ts";

const MODE_OF_PLAIN_FILE = "100644";

function giveModeToFile(files: Files, path: string, mode: string): Files {
  return Object.assign(new Map(files), { modes: new Map([...(files.modes ?? []), [path, mode]]) });
}

function keepModesOfFiles(before: Files, after: ReadonlyMap<string, string>): Files {
  if (before.modes === undefined) return after;
  return Object.assign(new Map(after), {
    modes: new Map([...before.modes].filter(([path]) => after.has(path))),
  });
}

export function modeOfFile(files: Files, path: string): string {
  return files.modes?.get(path) ?? MODE_OF_PLAIN_FILE;
}

export function putFileInFolder(held: Files, path: string, content: string, mode?: string): Files {
  const files = keepModesOfFiles(held, new Map([...held, [path, content]]));
  return mode === undefined ? files : giveModeToFile(files, path, mode);
}

export function takeFileFromFolder(held: Files, path: string): Files {
  return keepModesOfFiles(held, new Map([...held].filter(([each]) => each !== path)));
}
