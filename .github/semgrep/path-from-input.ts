import * as fs from "node:fs";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join, resolve } from "node:path";

const FOLDER_OF_REPORTS = "/srv/reports";

export function reportAskedByName(request: IncomingMessage): string {
  const url = new URL(request.url ?? "/", "http://boros");
  const name = url.searchParams.get("name") ?? "";
  // ruleid: boros.path-from-input
  return readFileSync(join(FOLDER_OF_REPORTS, name), "utf8");
}

export function reportAskedInsideFolder(request: IncomingMessage): string {
  const url = new URL(request.url ?? "/", "http://boros");
  const name = url.searchParams.get("name") ?? "";
  const report = resolve(FOLDER_OF_REPORTS, name);
  if (!report.startsWith(`${FOLDER_OF_REPORTS}/`)) return "";
  // ok: boros.path-from-input
  return readFileSync(report, "utf8");
}

export function reportAskedWhereItReallyIs(request: IncomingMessage): string {
  const url = new URL(request.url ?? "/", "http://boros");
  const report = realpathSync(join(FOLDER_OF_REPORTS, url.pathname));
  if (!report.startsWith(`${FOLDER_OF_REPORTS}/`)) return "";
  // ok: boros.path-from-input
  return readFileSync(report, "utf8");
}

export function reportRemovedByName(request: IncomingMessage): void {
  const url = new URL(request.url ?? "/", "http://boros");
  // ruleid: boros.path-from-input
  fs.rmSync(join(FOLDER_OF_REPORTS, url.pathname));
}

export function noteOfWhatWasAsked(request: IncomingMessage): void {
  const url = new URL(request.url ?? "/", "http://boros");
  // ok: boros.path-from-input
  writeFileSync(join(FOLDER_OF_REPORTS, "asked.txt"), url.pathname);
}

export function reportOfToday(): string {
  // ok: boros.path-from-input
  return readFileSync(join(FOLDER_OF_REPORTS, "today.md"), "utf8");
}

export function reportOpenedByName(request: IncomingMessage, reports: { open(name: string): string }): string {
  const url = new URL(request.url ?? "/", "http://boros");
  // ok: boros.path-from-input
  return reports.open(url.pathname);
}

export function reportOfFolderNamed(folder: { url: string }): string {
  // ok: boros.path-from-input
  return readFileSync(folder.url, "utf8");
}
