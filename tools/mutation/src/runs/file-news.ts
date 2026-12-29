export type FileNews = {
  readonly event: "started" | "ended";
  readonly file: string;
  readonly atMs: number;
};

export const OUTPUT_NAME_OF_FILE_NEWS = "borosFileNews";

const NANOSECONDS_PER_MS = 1_000_000;

export function msOnClockOfEveryProcess(): number {
  return Number(process.hrtime.bigint()) / NANOSECONDS_PER_MS;
}

export function lineOfFileNews(news: FileNews): string {
  return `${JSON.stringify(news)}\n`;
}
