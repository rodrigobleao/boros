import type { Finding } from "../finding.ts";

export const PATH_OF_THE_LIST_OF_WORDS = "tools/verify/src/documents/one-language.ts";
export const TESTS_THAT_HOLD_WORDS_OF_ANOTHER_LANGUAGE = [
  "tools/verify/src/documents/tests/one-language.test.ts",
  "tools/verify/src/tests/language.test.ts",
];
export const FILES_WRITTEN_BY_PROGRAMS_FROM_OUTSIDE = ["pnpm-lock.yaml"];

const WORDS_OF_PORTUGUESE_THAT_ENGLISH_NEVER_WRITES = [
  "não",
  "nao",
  "também",
  "tambem",
  "então",
  "entao",
  "você",
  "voce",
  "está",
  "estão",
  "isso",
  "isto",
  "uma",
  "pelo",
  "pela",
  "pelos",
  "pelas",
  "deve",
  "devem",
  "precisa",
  "fazer",
  "quando",
  "porque",
  "ainda",
  "aqui",
  "agora",
  "sempre",
  "muito",
  "nenhum",
  "nenhuma",
  "depois",
  "obrigado",
  "arquivo",
  "arquivos",
  "usuário",
  "função",
  "configuração",
  "informação",
  "versão",
  "padrão",
  "código",
  "página",
  "número",
  "preço",
  "preços",
  "português",
];

const WORDS_OF_SPANISH_THAT_ENGLISH_NEVER_WRITES = [
  "también",
  "pero",
  "cuando",
  "donde",
  "entonces",
  "ahora",
  "hacer",
  "tiene",
  "tienen",
  "puede",
  "pueden",
  "usted",
  "gracias",
  "nosotros",
  "siempre",
  "nunca",
  "archivo",
  "usuario",
  "contraseña",
  "más",
  "aquí",
  "así",
  "año",
  "después",
  "función",
  "configuración",
  "información",
  "versión",
  "español",
];

const WORDS_OF_ANOTHER_LANGUAGE: ReadonlySet<string> = new Set([
  ...WORDS_OF_PORTUGUESE_THAT_ENGLISH_NEVER_WRITES,
  ...WORDS_OF_SPANISH_THAT_ENGLISH_NEVER_WRITES,
]);

const WORD = /[\p{L}\p{M}]+/gu;
const START_OF_A_WORD_INSIDE_A_NAME = /(\p{Ll})(\p{Lu})/gu;
const LINE_BREAK = /\r?\n/;
const FIX =
  "Write it in English: the repository holds English only, whatever the language of the request. A name of another language that a test needs, for its letters, is an English word with the same letters, such as façade, naïve or résumé.";

export function wordsOfAnotherLanguage(line: string): string[] {
  const words = line.normalize("NFC").replaceAll(START_OF_A_WORD_INSIDE_A_NAME, "$1 $2").match(WORD) ?? [];
  return words.filter((word) => WORDS_OF_ANOTHER_LANGUAGE.has(word.toLowerCase()));
}

function describeWords(words: readonly string[]): string {
  return words.join(", ");
}

export function languageFindingsOfFile(file: Readonly<{ path: string; text: string }>): Finding[] {
  return file.text.split(LINE_BREAK).flatMap((line, index) => {
    const words = wordsOfAnotherLanguage(line);
    if (words.length === 0) return [];
    return [
      {
        rule: "boros/one-language",
        where: `${file.path}:${index + 1}`,
        problem: `It holds words of another language: ${describeWords(words)}.`,
        fix: FIX,
      },
    ];
  });
}

export function languageFindingsOfCommit(commit: Readonly<{ id: string; message: string }>): Finding[] {
  const words = wordsOfAnotherLanguage(commit.message);
  if (words.length === 0) return [];
  return [
    {
      rule: "boros/one-language",
      where: `the message of commit ${commit.id}`,
      problem: `It holds words of another language: ${describeWords(words)}.`,
      fix: `${FIX} Write the message again with git commit --amend or a rebase before the commit is pushed.`,
    },
  ];
}
