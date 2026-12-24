export function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

export function countWithNoun(count: number, thing: string): string {
  return `${count} ${thing}${count === 1 ? "" : "s"}`;
}
