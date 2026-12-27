import { readFileSync } from "node:fs";
import { dirname, join } from "node:path/posix";

type SourceOfWords = {
  readonly importedFrom: ReadonlyMap<string, string>;
  readonly declared: ReadonlyMap<string, string>;
};

const COMMENT = /^ *(?:\/\*[\s\S]*?\*\/|\/\/.*)\n/gm;
const IMPORT_OF_VALUES = /^import (?!type )([^;]+) from "(\.[^"]+)";$/gm;
const IMPORTED_NAMES = /^\{([^{}]*)\}$/;
const ONE_NAME = /^\w+$/;
const START_OF_DECLARATION = /^(?=(?:export )?(?:async )?(?:function|const|class|type) )/m;
const DECLARED_NAME = /^(?:export )?(?:async )?(?:function|const|class) (\w+)/;
const TEXT = /"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
const WORDS = /[a-z]{2,},? [a-z]{2,}/i;

function readImportedNames(path: string, written: string): string[] {
  const names = IMPORTED_NAMES.exec(written)?.[1]
    ?.split(",")
    .map((name) => name.trim());
  const values = names?.filter((name) => name !== "" && !name.startsWith("type "));
  if (values?.every((name) => ONE_NAME.test(name))) return values;
  throw new Error(`${path} imports in a way that this reader does not know: ${written}`);
}

function readSourceOfWords(root: string, path: string): SourceOfWords {
  const source = readFileSync(join(root, path), "utf8").replace(COMMENT, "");
  const imports = [...source.matchAll(IMPORT_OF_VALUES)].flatMap(([, written = "", from = ""]) =>
    readImportedNames(path, written).map((name) => [name, join(dirname(path), from)] as const),
  );
  const declarations = source.split(START_OF_DECLARATION).flatMap((declaration) => {
    const name = DECLARED_NAME.exec(declaration)?.[1];
    return name === undefined ? [] : [[name, declaration] as const];
  });
  return { importedFrom: new Map(imports), declared: new Map(declarations) };
}

export function findFilesWithWordsBehind(root: string, asker: string): string[] {
  const sources = new Map<string, SourceOfWords>();
  const met = new Set<string>();
  const found = new Set<string>();
  const sourceAt = (path: string): SourceOfWords => {
    const source = sources.get(path) ?? readSourceOfWords(root, path);
    sources.set(path, source);
    return source;
  };
  const followName = (path: string, name: string): void => {
    if (met.has(`${path} ${name}`)) return;
    met.add(`${path} ${name}`);
    const { importedFrom, declared } = sourceAt(path);
    const declaration = declared.get(name);
    if (declaration === undefined) throw new Error(`${path} declares no ${name}.`);
    if ((declaration.match(TEXT) ?? []).some((text) => WORDS.test(text))) found.add(path);
    for (const [used] of declaration.matchAll(/\w+/g)) {
      const from = importedFrom.get(used);
      if (from !== undefined) followName(from, used);
      else if (declared.has(used)) followName(path, used);
    }
  };
  for (const name of sourceAt(asker).declared.keys()) followName(asker, name);
  return [...found];
}
