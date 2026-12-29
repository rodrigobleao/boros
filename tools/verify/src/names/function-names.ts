import {
  type Identifier,
  isFunctionDeclaration,
  isIdentifier,
  isMethodDeclaration,
  isParameterDeclaration,
  isVariableDeclaration,
  isVariableStatement,
  type Node,
  SyntaxKind,
} from "typescript/ast";
import type { Finding } from "../finding.ts";
import { lineOfPosition } from "../shared/source-tokens.ts";
import type { ParsedSourceFile } from "../typescript-parser.ts";
import { canFileDeclareTests, FOLDER_OF_LINT_RULES } from "./file-kinds.ts";
import { NAMES_NOT_COMMENTS_SKILL_PATH } from "./skill.ts";

export const MAX_FUNCTION_NAME_WORDS = 6;

const WORDS_THAT_SAY_NOTHING_ALONE = new Set([
  "handle",
  "process",
  "do",
  "run",
  "get",
  "set",
  "check",
  "data",
  "info",
  "item",
  "value",
  "result",
  "util",
  "helper",
  "manager",
]);

const SHORT_FORMS_OF_WORDS = new Set([
  "cfg",
  "ctx",
  "err",
  "msg",
  "req",
  "res",
  "tmp",
  "val",
  "idx",
  "len",
  "num",
  "str",
  "obj",
  "arr",
  "fn",
  "cb",
  "param",
  "params",
  "arg",
  "args",
  "env",
  "dir",
  "src",
  "dst",
  "prev",
  "curr",
  "init",
  "impl",
  "utils",
]);

export const ONE_WORD_NAMES_OF_THE_VOCABULARY = new Set([
  "intent",
  "spec",
  "stream",
  "step",
  "gate",
  "policy",
  "kernel",
  "port",
  "adapter",
  "runtime",
  "event",
  "effect",
  "projection",
]);

const PARAMETER_NAMES_THAT_MISS_A_NOUN = new Set(["at", "of", "it", "the"]);

const KINDS_OF_FUNCTION_BOUND_TO_A_NAME = new Set<SyntaxKind>([
  SyntaxKind.ArrowFunction,
  SyntaxKind.FunctionExpression,
]);

const WORD_OF_CAMEL_CASE_NAME = /[A-Z]+(?![a-z])\d*|[A-Z]?[a-z]+\d*|\d+/g;

type NamedFunction = Readonly<{ name: string; path: string; where: string }>;

function isIdentifierThatIsThere(name: Node | undefined): name is Identifier {
  return name !== undefined && isIdentifier(name);
}

function isFunctionBoundToName(initializer: Node | undefined): boolean {
  return initializer !== undefined && KINDS_OF_FUNCTION_BOUND_TO_A_NAME.has(initializer.kind);
}

function identifiersOfFunctionsDeclaredBy(node: Node): Identifier[] {
  if (isFunctionDeclaration(node) || isMethodDeclaration(node)) {
    return [node.name].filter(isIdentifierThatIsThere);
  }
  if (isVariableDeclaration(node) && isFunctionBoundToName(node.initializer)) {
    return [node.name].filter(isIdentifierThatIsThere);
  }
  return [];
}

function describeNamedPlace(file: ParsedSourceFile, name: Identifier): NamedFunction {
  const where = `${file.path}:${lineOfPosition(file.text, name.getStart())}`;
  return { name: name.text, path: file.path, where };
}

function wordsOfCamelCaseName(name: string): string[] {
  return (name.match(WORD_OF_CAMEL_CASE_NAME) ?? []).map((word) => word.toLowerCase());
}

function refuseNameThatSaysNothing({ name, where }: NamedFunction, words: readonly string[]): Finding[] {
  if (!WORDS_THAT_SAY_NOTHING_ALONE.has(words.join(" "))) return [];
  return [
    {
      rule: "boros/function-name-says-nothing",
      where,
      problem: `The function name ${name} says nothing of what is done, or to what.`,
      fix: `Name the action and its object, as ${NAMES_NOT_COMMENTS_SKILL_PATH} tells under "Naming a function".`,
    },
  ];
}

function refuseNameWithShortForm({ name, where }: NamedFunction, words: readonly string[]): Finding[] {
  const shortForms = words.filter((word) => SHORT_FORMS_OF_WORDS.has(word));
  if (shortForms.length === 0) return [];
  return [
    {
      rule: "boros/function-name-short-form",
      where,
      problem: `The function name ${name} holds the short form ${shortForms.join(", ")}.`,
      fix: "Write the whole word: the only short forms are id, url, api, http, json and sql.",
    },
  ];
}

function refuseNameOfTooManyWords({ name, where }: NamedFunction, words: readonly string[]): Finding[] {
  if (words.length <= MAX_FUNCTION_NAME_WORDS) return [];
  return [
    {
      rule: "boros/function-name-length",
      where,
      problem: `The function name ${name} has ${words.length} words, and the limit is ${MAX_FUNCTION_NAME_WORDS}.`,
      fix: "A name that needs more words names a function that does more than one thing: split the function, then name the parts.",
    },
  ];
}

function refuseNameOfOneWord({ name, where }: NamedFunction, words: readonly string[]): Finding[] {
  const [onlyWord, ...otherWords] = words;
  if (onlyWord === undefined || otherWords.length > 0) return [];
  if (WORDS_THAT_SAY_NOTHING_ALONE.has(onlyWord) || ONE_WORD_NAMES_OF_THE_VOCABULARY.has(onlyWord)) return [];
  return [
    {
      rule: "boros/function-name-one-word",
      where,
      problem: `The function name ${name} is one word, so it does not say both what is done and to what.`,
      fix: `Name the action and its object, as ${NAMES_NOT_COMMENTS_SKILL_PATH} tells under "Naming a function". One word is a name only for a term of docs/glossary.md.`,
    },
  ];
}

function findingsForFunctionName(declared: NamedFunction, isHeldToOneName: boolean): Finding[] {
  const words = wordsOfCamelCaseName(declared.name);
  return [
    ...(isHeldToOneName ? refuseNameOfOneWord(declared, words) : []),
    ...refuseNameThatSaysNothing(declared, words),
    ...refuseNameWithShortForm(declared, words),
    ...refuseNameOfTooManyWords(declared, words),
  ];
}

function refuseParameterThatMissesNoun(file: ParsedSourceFile, node: Node): Finding[] {
  if (!isParameterDeclaration(node) || !isIdentifier(node.name)) return [];
  if (!PARAMETER_NAMES_THAT_MISS_A_NOUN.has(node.name.text)) return [];
  return [
    {
      rule: "boros/parameter-name",
      where: describeNamedPlace(file, node.name).where,
      problem: `The parameter name ${node.name.text} is a missing noun.`,
      fix: "Name the parameter for the thing it holds.",
    },
  ];
}

function findingsBelowNode(file: ParsedSourceFile, node: Node): Finding[] {
  const isHeldToOneName = isSourceHeldToOneName(file) && !isMethodDeclaration(node);
  const ownFindings = [
    ...identifiersOfFunctionsDeclaredBy(node)
      .map((name) => describeNamedPlace(file, name))
      .flatMap((declared) => findingsForFunctionName(declared, isHeldToOneName)),
    ...refuseParameterThatMissesNoun(file, node),
  ];
  const findingsOfChildren: Finding[] = [];
  node.forEachChild((child) => {
    findingsOfChildren.push(...findingsBelowNode(file, child));
  });
  return [...ownFindings, ...findingsOfChildren];
}

export function functionNameFindings(file: ParsedSourceFile): Finding[] {
  return findingsBelowNode(file, file.syntaxTree);
}

function functionsDeclaredAtTopLevel(file: ParsedSourceFile): NamedFunction[] {
  return file.syntaxTree.statements
    .flatMap((statement): readonly Node[] =>
      isVariableStatement(statement) ? statement.declarationList.declarations : [statement],
    )
    .flatMap(identifiersOfFunctionsDeclaredBy)
    .map((name) => describeNamedPlace(file, name));
}

export function isSourceHeldToOneName(file: ParsedSourceFile): boolean {
  return !canFileDeclareTests(file.path) && !file.path.startsWith(FOLDER_OF_LINT_RULES);
}

export function functionNameTakenFindings(files: readonly ParsedSourceFile[]): Finding[] {
  const declaredAtTopLevel = files.filter(isSourceHeldToOneName).flatMap(functionsDeclaredAtTopLevel);
  return declaredAtTopLevel.flatMap((declared) => {
    const sameNameElsewhere = declaredAtTopLevel
      .filter((other) => other.name === declared.name && other.path !== declared.path)
      .map((other) => other.where);
    if (sameNameElsewhere.length === 0) return [];
    return [
      {
        rule: "boros/function-name-taken",
        where: declared.where,
        problem: `The function name ${declared.name} is also declared at ${sameNameElsewhere.join(", ")}.`,
        fix: "One meaning has one name in the whole repository. Merge first: if the functions do the same thing, keep the one that both may import and delete the other. Then rename only what is left, each for what only it does.",
      },
    ];
  });
}
