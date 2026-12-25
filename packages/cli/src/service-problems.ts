import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { saidBy } from "@boros/application";
import { z } from "zod";
import { addressOf } from "./serve.ts";

const RepositorySchema = z.object({ repository: z.string() });

export function problemWithProjectFile(file: string): string | undefined {
  let written: unknown;
  try {
    // unobservable: encoding: JSON.parse turns a Buffer into the same text, so "utf8" changes nothing here.
    written = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return `cannot read the project file ${file}: ${String(error)}`;
  }
  const found = RepositorySchema.safeParse(written);
  if (!found.success) return `the project file ${file} names no repository`;
  return isAbsolute(found.data.repository)
    ? undefined
    : `the repository of ${file} is a relative path, and the service does not start where you are: write it as an absolute path`;
}

export function problemWithAddress(listen: string): string | undefined {
  try {
    addressOf(listen);
    return undefined;
  } catch (error) {
    return saidBy(error);
  }
}
