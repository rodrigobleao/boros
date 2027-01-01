import { posix } from "node:path";
import type { Mutant } from "../mutants/mutant.ts";
import { findSettingsOfRunner } from "../runs/tests.ts";
import { packageOf } from "../runs/tree.ts";
import type { Settings } from "../shared/settings.ts";
import { digestInHex, FilesOfProject, type FilesReached } from "./files-of-project.ts";
import {
  findFilesMeantByPath,
  findFilesOfNamedPackage,
  findModulesOfProject,
  type ModulesOfProject,
} from "./modules-of-project.ts";

export type NoticedWrongChange = {
  readonly mutant: Pick<Mutant, "file" | "start" | "end" | "kind" | "replacement">;
  readonly noticedBy: string;
};

export type MarkOfVerdict =
  | { readonly kind: "marked"; readonly mark: string }
  | { readonly kind: "unmarked"; readonly doubts: readonly string[] };

const DOUBT_WITHOUT_A_LOCK =
  "The project has neither pnpm-lock.yaml nor package-lock.json at its root, so which packages its tests run with is not known.";

function findFilesNamedInText(
  modules: ModulesOfProject,
  text: string,
  folders: readonly string[],
): readonly string[] {
  const namedByPath = folders.flatMap((folder) =>
    findFilesMeantByPath(modules, posix.join(".", folder, text)),
  );
  return [...namedByPath, ...(findFilesOfNamedPackage(modules, text) ?? [])];
}

function reachSettingsOfTests(
  root: string,
  modules: ModulesOfProject,
  files: FilesOfProject,
  inPackage: string,
): FilesReached {
  const { folder, files: settings } = findSettingsOfRunner(root, inPackage);
  const reached = files.reachByImports(settings);
  const named = reached.files.flatMap((file) =>
    files
      .readOnce(file)
      .texts.flatMap((text) => findFilesNamedInText(modules, text, [folder, posix.dirname(file)])),
  );
  return files.reachByImports([...settings, ...named]);
}

export function markVerdicts(
  root: string,
  { notCopied }: Pick<Settings, "notCopied">,
  noticed: readonly NoticedWrongChange[],
): MarkOfVerdict[] {
  const modules = findModulesOfProject(root, notCopied);
  if (modules.locks.length === 0)
    return noticed.map(() => ({ kind: "unmarked", doubts: [DOUBT_WITHOUT_A_LOCK] }));
  const locks = modules.locks.map(digestInHex);
  const files = new FilesOfProject(root, modules);
  const digestEach = (paths: readonly string[]) => paths.map((path) => [path, files.readOnce(path).digest]);
  const markVerdict = ({ mutant, noticedBy }: NoticedWrongChange): MarkOfVerdict => {
    const code = files.reachByImports([mutant.file, noticedBy]);
    const settings = reachSettingsOfTests(root, modules, files, packageOf(root, mutant.file));
    const doubts = [...code.doubts, ...settings.doubts];
    if (doubts.length > 0) return { kind: "unmarked", doubts };
    const wrongChange = [mutant.file, mutant.start, mutant.end, mutant.kind, mutant.replacement];
    const restsOn = [digestEach(code.files), locks, digestEach(settings.files)];
    return { kind: "marked", mark: digestInHex(JSON.stringify([wrongChange, noticedBy, restsOn])) };
  };
  try {
    return noticed.map(markVerdict);
  } finally {
    files.close();
  }
}
