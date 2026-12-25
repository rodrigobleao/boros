export function mostCharsOfEachText(lengths: readonly number[], roomChars: number): number {
  const shortestFirst = [...lengths].sort((one, other) => one - other);
  let charsLeft = roomChars;
  for (const [index, length] of shortestFirst.entries()) {
    const share = Math.floor(charsLeft / (shortestFirst.length - index));
    if (length > share) return share;
    charsLeft -= length;
  }
  return roomChars;
}
