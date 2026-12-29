import { describe, expect, it } from "vitest";
import { languageFindingsOfCommit, languageFindingsOfFile, wordsOfAnotherLanguage } from "../one-language.ts";

const FIX =
  "Write it in English: the repository holds English only, whatever the language of the request. A name of another language that a test needs, for its letters, is an English word with the same letters, such as façade, naïve or résumé.";

const WORDS_OF_PORTUGUESE = [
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

const WORDS_OF_SPANISH = [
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

describe("the words of another language", () => {
  it.each([
    ["Portuguese", WORDS_OF_PORTUGUESE],
    ["Spanish", WORDS_OF_SPANISH],
  ])("are each of the words of %s that English never writes", (_language, words) => {
    expect(wordsOfAnotherLanguage(words.join(" "))).toEqual(words);
  });

  it.each([
    [
      "a sentence of Portuguese in a document",
      "Isso não funciona quando o arquivo está vazio.",
      ["Isso", "não", "quando", "arquivo", "está"],
    ],
    [
      "a sentence of Portuguese typed without its marks",
      "voce tambem precisa fazer isto",
      ["voce", "tambem", "precisa", "fazer", "isto"],
    ],
    [
      "a sentence of Spanish",
      "Pero cuando el archivo tiene más de una línea",
      ["Pero", "cuando", "archivo", "tiene", "más"],
    ],
    ["a comment", "// ainda falta o caso de uma função vazia", ["ainda", "uma", "função"]],
    [
      "a message of an error",
      'throw new Error("Usuario o contraseña: siempre gracias");',
      ["Usuario", "contraseña", "siempre", "gracias"],
    ],
    [
      "the words of a name",
      "const arquivoDeConfiguração = lerArquivo();",
      ["arquivo", "Configuração", "Arquivo"],
    ],
    ["a name with underscores", "const NUMERO_DE_PAGINA_PELO_USUARIO = 3;", ["PELO", "USUARIO"]],
    ["a word in capitals", "NUNCA AGORA", ["NUNCA", "AGORA"]],
    ["a name of a file", "docs/preço de capa.md", ["preço"]],
  ])("are found in %s", (_what, line, words) => {
    expect(wordsOfAnotherLanguage(line)).toEqual(words);
  });

  it("are found when their marks are written as a letter and a mark of its own", () => {
    expect(wordsOfAnotherLanguage("na\u0303o")).toEqual(["não"]);
  });

  it.each([
    ["a sentence of English", "The run is parked when a gate fails, and the stream says why."],
    ["English words with the letters of other languages", "The façade of a naïve résumé, at the café."],
    ["proper names of people and places", "Ana, João, José, Peña, São Paulo, Málaga and Gonçalves"],
    ["words of code", "const todo = await fetch(url); for (const para of paras) del(para.con);"],
    ["short words that both languages share with English", "a de la el no se me a o e y con por para sin"],
    [
      "words that only hold a word of another language",
      "pelota pneumonia uniform unaware nonsense ahoy morose",
    ],
    ["the name of a test tool", "fast-check and vitest"],
    ["a word in another script", "Привет, мир"],
    ["an empty line", ""],
  ])("are none in %s", (_what, line) => {
    expect(wordsOfAnotherLanguage(line)).toEqual([]);
  });
});

describe("a file in another language", () => {
  it("is refused on each line that holds such a word, with the words and the fix", () => {
    const file = {
      path: "docs/tour.md",
      text: "# Tour\n\nO run para quando não há gate.\nThe end.\r\nAgora sim\n",
    };

    expect(languageFindingsOfFile(file)).toEqual([
      {
        rule: "boros/one-language",
        where: "docs/tour.md:3",
        problem: "It holds words of another language: quando, não.",
        fix: FIX,
      },
      {
        rule: "boros/one-language",
        where: "docs/tour.md:5",
        problem: "It holds words of another language: Agora.",
        fix: FIX,
      },
    ]);
  });

  it("is let through when it is in English", () => {
    expect(languageFindingsOfFile({ path: "docs/tour.md", text: "# Tour\n\nThe run stops.\n" })).toEqual([]);
  });
});

describe("the message of a commit in another language", () => {
  it("is refused with the commit, the words and how to write it again", () => {
    const commit = { id: "1601ecd2", message: "fix(kernel): corrige o caso\n\nPorque o gate não para.\n" };

    expect(languageFindingsOfCommit(commit)).toEqual([
      {
        rule: "boros/one-language",
        where: "the message of commit 1601ecd2",
        problem: "It holds words of another language: Porque, não.",
        fix: `${FIX} Write the message again with git commit --amend or a rebase before the commit is pushed.`,
      },
    ]);
  });

  it("is let through when it is in English", () => {
    const commit = { id: "1601ecd2", message: "docs: a boros that serves is written down\n\nRefs #1817\n" };

    expect(languageFindingsOfCommit(commit)).toEqual([]);
  });
});
