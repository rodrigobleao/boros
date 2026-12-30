import type { NamesOfProject } from "./names-of-project.ts";

const WORDS = /[\p{L}\p{N}]+/gu;
const ACCENTS = /\p{M}/gu;
const START_OF_WORD_IN_NAME = /([\p{Ll}\p{N}])(\p{Lu})/gu;
const BETWEEN_WORDS_AS_WRITTEN = /[^\p{L}\p{N}\p{M}._-]+/u;
const FROM_FIRST_DOT = /\..*/;
const DOTS_AT_ENDS = /^\.+|\.+$/g;
const HAS_CAPITAL = /\p{Lu}/u;

const FORMS_OF_ADDRESS = [
  /:\/\//,
  /\S@\S/,
  /[\p{L}\p{N}_-]\.\p{L}{2,}/u,
  /\d{1,3}(?:\.\d{1,3}){3}/,
  /:[\da-f]*:/i,
  /\blocalhost\b/i,
  /(?:^|\s)[~.]{0,2}[/\\]\S/,
  /[^\s/\\]+[/\\][^\s/\\]+[/\\]\S/,
];

function listWordsWithoutCaseOrAccents(text: string): string[] {
  const plain = text.normalize("NFKD").replace(ACCENTS, "").replace(START_OF_WORD_IN_NAME, "$1 $2");
  return plain.toLowerCase().match(WORDS) ?? [];
}

function joinWordsOfName(name: string): string {
  return listWordsWithoutCaseOrAccents(name).join("");
}

function joinEachRunOfWords(text: string): ReadonlySet<string> {
  const words = listWordsWithoutCaseOrAccents(text);
  return new Set(
    words.flatMap((_, first) =>
      words.slice(first).map((_last, more) => words.slice(first, first + more + 1).join("")),
    ),
  );
}

function hasMoreThanOneWord(name: string): boolean {
  return listWordsWithoutCaseOrAccents(name).length > 1;
}

function isFileNamed(path: string, asWritten: ReadonlySet<string>, joined: ReadonlySet<string>): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  // why: a file named by one plain word, as a script named test, cannot be told from the word, and every question that says it would be dropped; held by "leaves a question that says the plain word by which a file is named"
  if (!hasMoreThanOneWord(name)) return HAS_CAPITAL.test(name) && asWritten.has(name);
  const beforeEnding = name.replace(DOTS_AT_ENDS, "").replace(FROM_FIRST_DOT, "");
  return [name, beforeEnding].some((each) => hasMoreThanOneWord(each) && joined.has(joinWordsOfName(each)));
}

export function whatQuestionNames(question: string, names: NamesOfProject): string | undefined {
  const runs = joinEachRunOfWords(question);
  const isNamed = (name: string) => runs.has(joinWordsOfName(name));
  if (names.project.some(isNamed)) return "a name of the project";
  if (names.repository.some(isNamed)) return "a name of its repository";
  if (names.streams.some(isNamed)) return "the name of a stream";
  if (names.people.some(isNamed)) return "the name of a person who may ask for work";
  const written = question.split(BETWEEN_WORDS_AS_WRITTEN).map((word) => word.replace(DOTS_AT_ENDS, ""));
  const asWritten = new Set(written);
  const joined = new Set(written.map(joinWordsOfName));
  if (names.files.some((path) => isFileNamed(path, asWritten, joined))) return "the name of a file";
  return FORMS_OF_ADDRESS.some((form) => form.test(question)) ? "an address" : undefined;
}
