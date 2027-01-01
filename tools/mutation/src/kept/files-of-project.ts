import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { Reader } from "../mutants/source.ts";
import { findFilesOfImport, findMocksOfProject, type ModulesOfProject } from "./modules-of-project.ts";
import { findNamesInCode } from "./names-in-code.ts";

const CODE = /\.[cm]?[jt]sx?$/;

const HOLDS_NO_IMPORT = /\.json$/;

export type FileOfProject = {
  readonly digest: string;
  readonly imported: readonly string[];
  readonly texts: readonly string[];
  readonly doubts: readonly string[];
};

export type FilesReached = { readonly files: readonly string[]; readonly doubts: readonly string[] };

export function digestInHex(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

export class FilesOfProject {
  private readonly reader = new Reader();
  private readonly known = new Map<string, FileOfProject>();
  private readonly root: string;
  private readonly modules: ModulesOfProject;

  constructor(root: string, modules: ModulesOfProject) {
    this.root = root;
    this.modules = modules;
  }

  readOnce(file: string): FileOfProject {
    const known = this.known.get(file) ?? this.readFromDisk(file);
    this.known.set(file, known);
    return known;
  }

  reachByImports(starts: readonly string[]): FilesReached {
    const files = new Set(starts);
    const doubts: string[] = [];
    for (const file of files) {
      const read = this.readOnce(file);
      for (const imported of read.imported) files.add(imported);
      doubts.push(...read.doubts);
    }
    return { files: [...files].sort(), doubts };
  }

  close(): void {
    this.reader.close();
  }

  private readFromDisk(file: string): FileOfProject {
    const content = readFileSync(join(this.root, file));
    const code = CODE.test(file) ? content.toString() : "";
    const names = findNamesInCode(this.reader.read(code, file).root);
    const imported = names.mayLoadMocks ? findMocksOfProject(this.modules) : [];
    const doubts = names.doubts.map((doubt) => `${file} ${doubt}.`);
    for (const module of names.imported) {
      const files = findFilesOfImport(this.modules, module, posix.dirname(file));
      if (files === undefined) {
        doubts.push(
          `${file} imports "${module}", which leads to no file of the project and to no package that its lock names.`,
        );
        continue;
      }
      imported.push(...files);
      if (files.some((one) => !CODE.test(one) && !HOLDS_NO_IMPORT.test(one)))
        doubts.push(`${file} imports "${module}", and this tool does not read what such a file imports.`);
    }
    return { digest: digestInHex(content), imported, texts: names.texts, doubts };
  }
}
