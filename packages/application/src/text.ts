const MAX_FITTED_NAME_CHARS = 40;

export function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

export function countWithNoun(count: number, thing: string): string {
  return `${count} ${thing}${count === 1 ? "" : "s"}`;
}

export function fitNameOfStream(name: string): string {
  const words = name.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return words.join("-").slice(0, MAX_FITTED_NAME_CHARS);
}
