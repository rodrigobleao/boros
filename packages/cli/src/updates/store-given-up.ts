const MAX_CHARS_OF_LOST_THINGS_KEPT = 1_000;

export type StoreGivenUp = { readonly path: string; readonly lost: readonly string[] };

export function describeStoreGivenUp({ path, lost }: StoreGivenUp, listed: readonly string[] = lost): string {
  const whereKept = `The store of that version is kept at ${path}`;
  if (lost.length === 0) {
    return `${whereKept}, and the store that was put back lacks nothing that was asked, recorded or done in it.`;
  }
  const more = lost.length - listed.length;
  return [
    `${whereKept}, and the store that was put back lacks this of it:`,
    ...listed.map((thing) => `- ${thing}`),
    ...(more === 0 ? [] : [`- and ${more} more`]),
  ].join("\n");
}

export function describeStoreGivenUpForRecord(given: StoreGivenUp): string {
  const { lost } = given;
  const charsUpTo = (place: number) => lost.slice(0, place + 1).join("").length;
  const fitting = lost.filter((_thing, place) => charsUpTo(place) <= MAX_CHARS_OF_LOST_THINGS_KEPT);
  return describeStoreGivenUp(given, fitting);
}
