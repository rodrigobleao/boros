type SizeOfChange = {
  readonly lines: number;
  readonly filesWithUncountedLines?: number | undefined;
};

export function describeWhyChangeIsLarge(size: SizeOfChange, largeChangeLines: number): string | undefined {
  const { lines, filesWithUncountedLines } = size;
  if (lines > largeChangeLines) return `It changes ${lines} lines, more than ${largeChangeLines}.`;
  if (!filesWithUncountedLines) return undefined;
  return `The lines of ${filesWithUncountedLines} of its files could not be counted, so the change is taken for a large one.`;
}
