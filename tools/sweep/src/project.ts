import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { API, type Project } from "typescript/sync";

const OPTIONS_OF_EVERY_PACKAGE = "tsconfig.base.json";
const ENDINGS_OF_TYPESCRIPT = [".ts", ".mts"];
const END_OF_PATH_IN_GIT_LIST = "\0";

export type ProjectOfRepository = Readonly<{ root: string; project: Project }>;

export function listSourcePathsOfRepository(root: string): string[] {
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
  })
    .split(END_OF_PATH_IN_GIT_LIST)
    .filter((path) => ENDINGS_OF_TYPESCRIPT.some((ending) => path.endsWith(ending)));
}

export function withProjectOfRepository<Outcome>(
  root: string,
  useProject: (repository: ProjectOfRepository) => Outcome,
): Outcome {
  const realRoot = realpathSync(root);
  const api = new API({ cwd: realRoot });
  try {
    const { options } = api.parseConfigFile(join(realRoot, OPTIONS_OF_EVERY_PACKAGE));
    const rootFiles = listSourcePathsOfRepository(realRoot).map((path) => join(realRoot, path));
    const program = api.createProgram(rootFiles, options);
    return useProject({ root: realRoot, project: program.getProject() });
  } finally {
    api.close();
  }
}
