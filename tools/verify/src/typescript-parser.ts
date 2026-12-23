import type { SourceFile } from "typescript/ast";
import { API } from "typescript/sync";

export type ParsedSourceFile = Readonly<{ path: string; text: string; syntaxTree: SourceFile }>;

export type ParseSourceFile = (path: string, text: string) => ParsedSourceFile;

export type TypeScriptParser = Readonly<{ parseSourceFile: ParseSourceFile; stopCompiler: () => void }>;

export function startTypeScriptParser(): TypeScriptParser {
  const compiler = new API();
  return {
    parseSourceFile: (path, text) => ({
      path,
      text,
      syntaxTree: compiler.createSourceFile(`/${path}`, text).sourceFile,
    }),
    stopCompiler: () => compiler.close(),
  };
}

export function withTypeScriptParser<Outcome>(
  useParser: (parseSourceFile: ParseSourceFile) => Outcome,
): Outcome {
  const parser = startTypeScriptParser();
  try {
    return useParser(parser.parseSourceFile);
  } finally {
    parser.stopCompiler();
  }
}
