import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isAbsence } from "@boros/kernel";
import { LINK_PATH_FILE, REGISTRY, realPathIfThere } from "../candidate/checkout.ts";
import { namesInFolderIfThere } from "./at-work.ts";

async function realPathAlsoWhenGone(path: string): Promise<string> {
  return (await realPathIfThere(path)) ?? join(await realPathAlsoWhenGone(dirname(path)), basename(path));
}

async function linkNamedByRegistration(registration: string): Promise<string> {
  try {
    return (await readFile(join(registration, LINK_PATH_FILE), "utf8")).trim();
  } catch (error) {
    if (isAbsence(error)) return "";
    throw error;
  }
}

async function isRegistrationOf(registration: string, workspace: string): Promise<boolean> {
  const link = await linkNamedByRegistration(registration);
  if (link === "") return basename(registration) === basename(workspace);
  return (await realPathAlsoWhenGone(dirname(link))) === (await realPathAlsoWhenGone(workspace));
}

export async function registrationsOfWorkspace(repository: string, workspace: string): Promise<string[]> {
  const registry = join(repository, REGISTRY);
  const found: string[] = [];
  for (const name of await namesInFolderIfThere(registry)) {
    const registration = join(registry, name);
    if (await isRegistrationOf(registration, workspace)) found.push(registration);
  }
  return found;
}
