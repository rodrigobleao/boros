import * as childProcess from "node:child_process";
import { exec, execFile, execSync, spawn } from "node:child_process";

export function listFolderByShell(folder: string): void {
  // ruleid: boros.shell-line-from-input
  exec(`ls ${folder}`);
}

export function readBranchByShell(branch: string): string {
  // ruleid: boros.shell-line-from-input
  return execSync("git log " + branch, { encoding: "utf8" });
}

export function startProgramInShell(program: string, words: string[]): void {
  // ruleid: boros.shell-line-from-input
  spawn(program, words, { shell: true });
}

export function listFolder(folder: string): void {
  // ok: boros.shell-line-from-input
  execFile("ls", [folder]);
}

export function startProgram(program: string, words: string[]): void {
  // ok: boros.shell-line-from-input
  spawn(program, words, { shell: false });
}

export function showVersionByShell(): void {
  // ok: boros.shell-line-from-input
  exec("git --version");
}

export function showStatusByShell(): string {
  // ok: boros.shell-line-from-input
  return execSync("git status --short", { encoding: "utf8" });
}

export function removeFolderByShell(folder: string): void {
  // ruleid: boros.shell-line-from-input
  childProcess.execSync(`rm -r ${folder}`);
}

export function listFolderByChildShell(folder: string): void {
  // ruleid: boros.shell-line-from-input
  childProcess.exec(`ls ${folder}`);
}

export function showVersionByChildShell(): void {
  // ok: boros.shell-line-from-input
  childProcess.exec("node --version");
}

export function showBranchByChildShell(): string {
  // ok: boros.shell-line-from-input
  return childProcess.execSync("git branch --show-current", { encoding: "utf8" });
}

export function firstMatchOfPattern(pattern: RegExp, text: string): RegExpExecArray | null {
  // ok: boros.shell-line-from-input
  return pattern.exec(text);
}
