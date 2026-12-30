import { readFileSync } from "node:fs";
import { dirname, join } from "node:path/posix";

export type DeclarationWithWords = { readonly path: string; readonly name: string };
type ReachedName = DeclarationWithWords & { readonly isPutInWords: boolean };

type SourceOfWords = {
  readonly broughtFrom: ReadonlyMap<string, string>;
  readonly declared: ReadonlyMap<string, string>;
};

const COMMENT = /^ *(?:\/\*[\s\S]*?\*\/|\/\/.*)\n/gm;
const VALUES_BROUGHT = /^(?:import (?!type )([^;]+)|export (\{[^{}]*\})) from "(\.[^"]+|@boros\/[^"]+)";$/gm;
const ALL_PASSED_ON = /^export \* from "(\.[^"]+)";$/gm;
const NAMES_BROUGHT = /^\{([^{}]*)\}$/;
const ONE_NAME = /^\w+$/;
const PACKAGE_OF_BOROS = /^@boros\/(.+)$/;
const START_OF_DECLARATION = /^(?=(?:export )?(?:async )?(?:function|const|class|type) )/m;
const DECLARED_NAME = /^(?:export )?(?:async )?(?:function|const|class) (\w+)/;
const DECLARES_FUNCTION =
  /^(?:export )?(?:async )?function |^[^=]*= (?:async )?(?:\([^)]*\)|\w+)(?:: [^=]+)? =>/;
const TEXT =
  /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\$]|\\.|\$(?!\{)|\$\{(?:[^`{}]|`[^`]*`|\{[^{}]*\})*\})*`/g;
const PUT_IN_TEXT = /\$\{(?:[^`{}]|`[^`]*`|\{[^{}]*\})*\}/g;
const LIST_READ_OUT = /\w+\.options\b|\bObject\.(?:keys|values|entries)\(\w+\)|\benum: (?:\[[^\]]*\]|\S+)/g;
const LETTER = /[a-z]/i;
const LETTER_AND_SPACE = /[a-z][\s\S]* | [\s\S]*[a-z]/i;
const NUMBER = /\b\d/;
const STEP_TEXT_JOINED = /\bskills\.(\w+)/g;

function readNamesBrought(path: string, written: string): string[] {
  const names = NAMES_BROUGHT.exec(written)?.[1]
    ?.split(",")
    .map((name) => name.trim());
  const values = names?.filter((name) => name !== "" && !name.startsWith("type "));
  if (values?.every((name) => ONE_NAME.test(name))) return values;
  throw new Error(`${path} imports in a way that this reader does not know: ${written}`);
}

function findFileBroughtFrom(path: string, from: string): string {
  const named = PACKAGE_OF_BOROS.exec(from)?.[1];
  return named === undefined ? join(dirname(path), from) : `packages/${named}/src/index.ts`;
}

function readSourceOfWords(root: string, path: string): SourceOfWords {
  const source = readFileSync(join(root, path), "utf8").replace(COMMENT, "");
  const brought = [...source.matchAll(VALUES_BROUGHT)].flatMap(
    ([, imported = "", passedOn = "", from = ""]) =>
      readNamesBrought(path, imported || passedOn).map(
        (name) => [name, findFileBroughtFrom(path, from)] as const,
      ),
  );
  const passedOnWhole = [...source.matchAll(ALL_PASSED_ON)].flatMap(([, from = ""]) => {
    const file = findFileBroughtFrom(path, from);
    const { broughtFrom, declared } = readSourceOfWords(root, file);
    return [...broughtFrom.keys(), ...declared.keys()].map((name) => [name, file] as const);
  });
  const declarations = source.split(START_OF_DECLARATION).flatMap((declaration) => {
    const name = DECLARED_NAME.exec(declaration)?.[1];
    return name === undefined ? [] : [[name, declaration] as const];
  });
  return { broughtFrom: new Map([...passedOnWhole, ...brought]), declared: new Map(declarations) };
}

const nameWithPath = ({ path, name }: DeclarationWithWords): string => `${name} of ${path}`;

const listTextsOf = (declaration: string): readonly string[] => declaration.match(TEXT) ?? [];

function hasWordsToSay(declaration: string, isPutInWords: boolean): boolean {
  const texts = listTextsOf(declaration);
  if (texts.some((text) => LETTER_AND_SPACE.test(text))) return true;
  if (!isPutInWords) return false;
  if (texts.some((text) => LETTER.test(text))) return true;
  return !DECLARES_FUNCTION.test(declaration) && NUMBER.test(declaration);
}

function listNamesPutInWordsOf(declaration: string, isPutInWords: boolean): ReadonlySet<string> {
  const sentences = listTextsOf(declaration).filter((text) =>
    LETTER_AND_SPACE.test(text.replace(PUT_IN_TEXT, "")),
  );
  const put = sentences.flatMap((text) => text.match(PUT_IN_TEXT) ?? []);
  const isValuePutInWords = isPutInWords && !DECLARES_FUNCTION.test(declaration);
  const saying = isValuePutInWords ? [declaration] : [...put, ...(declaration.match(LIST_READ_OUT) ?? [])];
  return new Set(saying.flatMap((part) => part.match(/\w+/g) ?? []));
}

function listFilesWithWordsOf(path: string, declaration: string, isPutInWords: boolean): string[] {
  const stepTexts = [...declaration.matchAll(STEP_TEXT_JOINED)].map(
    ([, name]) => `packages/cli/skills/${name}.md`,
  );
  return hasWordsToSay(declaration, isPutInWords) ? [path, ...stepTexts] : stepTexts;
}

function listReachedFrom(reached: ReachedName, { broughtFrom, declared }: SourceOfWords): ReachedName[] {
  const { path, name, isPutInWords } = reached;
  const declaration = declared.get(name);
  const passedOnFrom = broughtFrom.get(name);
  if (declaration !== undefined) {
    const putInWords = listNamesPutInWordsOf(declaration, isPutInWords);
    const used = (declaration.match(/\w+/g) ?? []).filter(
      (word) => declared.has(word) || broughtFrom.has(word),
    );
    return used.map((word) => ({ path, name: word, isPutInWords: putInWords.has(word) }));
  }
  if (passedOnFrom !== undefined) return [{ path: passedOnFrom, name, isPutInWords }];
  throw new Error(`${path} declares no ${name}.`);
}

export function findWordsBehind(
  root: string,
  asker: string,
  toldToNoAgentWithAllBehind: readonly DeclarationWithWords[] = [],
): DeclarationWithWords[] {
  const sources = new Map<string, SourceOfWords>();
  const sourceAt = (path: string): SourceOfWords => {
    const source = sources.get(path) ?? readSourceOfWords(root, path);
    sources.set(path, source);
    return source;
  };
  const stops = new Set(toldToNoAgentWithAllBehind.map(nameWithPath));
  const met = new Set<string>();
  const found = new Map<string, DeclarationWithWords>();
  const toFollow = [...sourceAt(asker).declared.keys()].map(
    (name): ReachedName => ({ path: asker, name, isPutInWords: false }),
  );
  for (const reached of toFollow) {
    const { path, name, isPutInWords } = reached;
    const step = `${nameWithPath(reached)} ${isPutInWords}`;
    if (met.has(step)) continue;
    met.add(step).add(nameWithPath(reached));
    if (stops.has(nameWithPath(reached))) continue;
    for (const file of listFilesWithWordsOf(path, sourceAt(path).declared.get(name) ?? "", isPutInWords)) {
      found.set(nameWithPath({ path: file, name }), { path: file, name });
    }
    toFollow.push(...listReachedFrom(reached, sourceAt(path)));
  }
  const missed = [...stops].filter((stop) => !met.has(stop));
  if (missed.length > 0) throw new Error(`${asker} does not reach ${missed.join(", ")}.`);
  return [...found.values()];
}
