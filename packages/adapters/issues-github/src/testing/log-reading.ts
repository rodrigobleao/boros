import { vi } from "vitest";
import { LOG_TAIL_CHARS, type LogReading } from "../checks/log-tail.ts";
import { fetchLogOfActionsJob } from "../checks/logs.ts";
import { LINES_THAT_TELL_NOTHING } from "../constants.ts";

/** Where GitHub is for the tests of a log, which stub what answers there, and what a call needs. */
export const API = "https://api.example";
export const REACH = { api: API, token: "a-secret", timeoutMs: 5_000 };

/** What starts the styles that programs write for a terminal. */
export const ESC = String.fromCharCode(27);

/** The log read whole, the way it was read before it was read as it comes: what the streamed reading has to match. */
export function wholly(log: string): LogReading {
  const text = log
    .replaceAll(/^\d{4}-\d\d-\d\dT[\d:.]+Z /gm, "")
    .replaceAll(new RegExp(`${ESC}\\[[\\d;]*m`, "g"), "");
  const lines = text.split("\n");
  const last = lines.findLastIndex((line) => line.startsWith("##[error]"));
  const upTo = last < 0 ? text : `${lines.slice(0, last + 1).join("\n")}\n`;
  return {
    kind: "read",
    tail: upTo.slice(-LOG_TAIL_CHARS),
    ranOutOfTime: lines.some(
      (line) => line.startsWith("##[error]") && line.includes("exceeded the maximum execution time"),
    ),
    couldTellNothing: text.split(/\r?\n/).some((line) => LINES_THAT_TELL_NOTHING.includes(line)),
    refusedLists: "",
  };
}

/** The bytes of a text cut at the given places, which may fall inside a character. */
export function cut(bytes: Uint8Array, cutPositions: readonly number[]): Uint8Array[] {
  const places = [...new Set(cutPositions.map((each) => each % (bytes.length + 1)))].sort(
    (one, other) => one - other,
  );
  return [0, ...places].map((from, index) => bytes.slice(from, places[index] ?? bytes.length));
}

/** Makes GitHub point to a log, and serve it in the given pieces. */
export function served(pieces: readonly Uint8Array[], location = "/blob/7"): void {
  vi.stubGlobal("fetch", async (address: unknown) => {
    if (String(address).endsWith("/logs")) return new Response(null, { status: 302, headers: { location } });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const piece of pieces) controller.enqueue(piece);
        controller.close();
      },
    });
    return new Response(body, { status: 200 });
  });
}

/** The log as boros reads it, served in the given pieces. */
export async function streamed(pieces: readonly Uint8Array[]): Promise<LogReading> {
  served(pieces);
  const log = await fetchLogOfActionsJob(REACH, "shop/books", 7);
  if (log.kind !== "read") throw new Error(`The log was not read: ${log.kind}.`);
  return log;
}

export const encoded = (text: string) => new TextEncoder().encode(text);
export const everyBytes = (text: string, size: number) =>
  cut(
    encoded(text),
    Array.from({ length: Math.ceil(encoded(text).length / size) }, (_, index) => (index + 1) * size),
  );
