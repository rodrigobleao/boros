import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";

/** How many lines of each log the brief carries. */
export const LOG_TAIL_LINES = 200;
/** How many bytes of a log are read to find its tail. */
const TAIL_BYTES = 256 * 1024;
/** What replaces a secret in a text. */
export const MASK = "***";

/**
 * `text` with secrets masked: GitHub and Anthropic tokens, bearer tokens, 64-character hex tokens (the CLI token),
 * passwords in URLs, `token=`/`secret:`-style assignments, and every value of `known` (secrets the watchdog read).
 */
export function maskSecrets(text: string, known: string[] = []): string {
  let out = text;
  for (const secret of known.filter((s) => s.trim().length >= 8)) out = out.split(secret.trim()).join(MASK);
  return out
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})/g, MASK)
    .replace(/\bsk-(ant-)?[A-Za-z0-9_-]{16,}/g, MASK)
    .replace(/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${MASK}`)
    .replace(/\b[a-f0-9]{64}\b/gi, MASK)
    .replace(/(\w+:\/\/[^/\s:@]+):[^@\s/]+@/g, `$1:${MASK}@`)
    .replace(
      /\b([A-Za-z_]*(?:token|secret|password|passwd|api[_-]?key|private[_-]?key)[A-Za-z_]*)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
      `$1$2${MASK}`,
    );
}

/** The last `lines` lines of a file; "" when it is missing or unreadable. */
export function tailOf(file: string, lines: number = LOG_TAIL_LINES): string {
  try {
    if (!existsSync(file)) return "";
    const size = statSync(file).size;
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    const fd = openSync(file, "r");
    try {
      readSync(fd, buffer, 0, length, size - length);
    } finally {
      closeSync(fd);
    }
    const all = buffer.toString("utf8").split("\n");
    if (all.at(-1) === "") all.pop();
    return all.slice(-lines).join("\n");
  } catch {
    // A log the watchdog cannot read leaves the brief without it.
    return "";
  }
}

/** The log files a launchd plist names (StandardOutPath, StandardErrorPath), without duplicates. */
export function plistLogFiles(plistFile: string): string[] {
  let xml: string;
  try {
    xml = readFileSync(plistFile, "utf8");
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const key of ["StandardOutPath", "StandardErrorPath"]) {
    const m = new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(xml);
    const file = m?.[1]?.trim();
    if (file && !files.includes(file)) files.push(file);
  }
  return files;
}

export interface BriefInput {
  /** The watchdog's status (status.json): its readings, ladder and steps. */
  status: unknown;
  /** The incident file's content. */
  incident: unknown;
  /** The release history: versions the watchdog saw, release tags, blocked tags, main's last commits. */
  versions: string;
  /** Each log's tail, masked, by file. */
  logs: Array<{ file: string; tail: string }>;
  /** The fix branch the working copy is on. */
  branch: string;
  /** The command that calls the watchdog's operations. */
  opsCommand: string;
  /** Where the agent writes its report. */
  reportFile: string;
  /** How long it may run. */
  minutes: number;
}

/** The repair agent's brief: what it may do, then the watchdog's view, the incident, the versions and the logs. */
export function repairBrief(b: BriefInput): string {
  const json = (value: unknown) => `\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\``;
  const logs = b.logs.length
    ? b.logs.map((l) => `### ${l.file}\n\n\`\`\`\n${l.tail || "(empty or unreadable)"}\n\`\`\``).join("\n\n")
    : "(no log found)";
  return `# boros repair agent

You are boros's last-resort repair agent. The boros heart (the daemon that runs boros) is unhealthy and the
watchdog's restart ladder (graceful restart, forced restart) did not bring it back. Find why and fix it.

## What you may do

- The current folder is your own working copy of the boros repository, on the fresh branch \`${b.branch}\` made from
  \`main\`. Fix the cause in the code there and commit it (\`git commit\`), with a test for the fix when you can. The
  watchdog pushes the branch and opens a pull request after you end; boros reviews and merges it once it is healthy.
  Never try to push, merge or reach GitHub with credentials: you have none.
- You can write only in this working copy and in your temporary folder (\`$TMPDIR\`). No file in those two folders
  can be executed or loaded as native code: run a script through its interpreter (\`sh script.sh\`, \`node file.mjs\`),
  and expect installed tools with native binaries not to start there; CI tests your fix on the pull request. You
  cannot run launchctl, signal processes that are not yours, or open other applications.
- To act on the heart, call the watchdog's operations, and only those:
  - \`${b.opsCommand} status\`: the watchdog's status now.
  - \`${b.opsCommand} restart\`: a graceful restart of the heart (then the forced one if it stays unhealthy).
  - \`${b.opsCommand} rollback\`: roll the running release back to the previous good one.
  - \`${b.opsCommand} restore <backup>\`: restore the state database from one of its backups.
  - \`${b.opsCommand} cleanup\`: delete the temporary folders of ended sessions to free disk space.
- You have ${b.minutes} minutes; then you are stopped.
- Before you end, write your report to \`${b.reportFile}\`: what you found, what you changed or ran, and what is still
  wrong. It is added to the incident, which becomes a FIX card.

## The watchdog's view

${json(b.status)}

## The incident

${json(b.incident)}

## Versions

\`\`\`
${b.versions}
\`\`\`

## Log tails (secrets masked)

${logs}
`;
}
