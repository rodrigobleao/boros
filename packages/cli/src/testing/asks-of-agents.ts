import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path/posix";

const SOURCES_OF_APPLICATION = "packages/application/src";
const HAND_ON_WHAT_OTHERS_ASK = [
  `${SOURCES_OF_APPLICATION}/agent/ask-runtime.ts`,
  `${SOURCES_OF_APPLICATION}/agent/closing.ts`,
  `${SOURCES_OF_APPLICATION}/agent/waits-under-pause.ts`,
];
const WORK_NAMED = /\bpurpose: "(\w+)"/g;
const ASKS_AN_AGENT =
  /\bruntime\.start\(|^import \{[^}]*\b(?:reportOf|startRunAndTellOpening)\b[^}]*\} from "(?:\.|\.\.\/agent)\/ask-runtime\.ts";$/m;

export const WORK_NOT_NAMED = "work that the file does not name";

export type AskOfAgent = readonly [work: string, path: string];

function isSourceOfApplication(name: string): boolean {
  return name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.startsWith("testing/");
}

export function listAsksOfAgents(root: string, isWorkOfAgent: (work: string) => boolean): AskOfAgent[] {
  const names = readdirSync(join(root, SOURCES_OF_APPLICATION), { recursive: true, encoding: "utf8" });
  const paths = names.filter(isSourceOfApplication).map((name) => join(SOURCES_OF_APPLICATION, name));
  return paths.sort().flatMap((path): AskOfAgent[] => {
    if (HAND_ON_WHAT_OTHERS_ASK.includes(path)) return [];
    const source = readFileSync(join(root, path), "utf8");
    const named = [...source.matchAll(WORK_NAMED)].map(([, work = ""]) => work).filter(isWorkOfAgent);
    if (named.length > 0) return named.map((work) => [work, path]);
    return ASKS_AN_AGENT.test(source) ? [[WORK_NOT_NAMED, path]] : [];
  });
}
