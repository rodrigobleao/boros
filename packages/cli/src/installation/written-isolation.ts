import { type Isolation, IsolationSchema } from "@boros/application";
import { listPathsToCome, type PathPattern, pathOfPattern, pathPatternSchemaOf } from "@boros/kernel";
import { z } from "zod";

const WrittenPathsSchema = z.array(pathPatternSchemaOf(z.string())).default([]);

const WrittenIsolationSchema = z.looseObject({
  writablePaths: WrittenPathsSchema,
  readablePaths: WrittenPathsSchema,
  deniedReadPaths: WrittenPathsSchema,
  protectedPaths: WrittenPathsSchema,
});
type WrittenIsolation = z.infer<typeof WrittenIsolationSchema>;

function mapEachListOfPaths(
  written: WrittenIsolation,
  pathsOf: (patterns: readonly PathPattern[]) => string[],
) {
  return {
    writablePaths: pathsOf(written.writablePaths),
    readablePaths: pathsOf(written.readablePaths),
    deniedReadPaths: pathsOf(written.deniedReadPaths),
    protectedPaths: pathsOf(written.protectedPaths),
  };
}

export type IsolationPathsToCome = Readonly<ReturnType<typeof mapEachListOfPaths>>;

export function readWrittenIsolation(content: unknown): {
  readonly isolation: Isolation;
  readonly isolationToCome: IsolationPathsToCome;
} {
  const written = WrittenIsolationSchema.parse(content);
  const plain = mapEachListOfPaths(written, (patterns) => patterns.map(pathOfPattern));
  return {
    isolation: IsolationSchema.parse({ ...written, ...plain }),
    isolationToCome: mapEachListOfPaths(written, listPathsToCome),
  };
}
