import { writeFileSync } from "node:fs";
import { join } from "node:path";

export function writeShellProgram(folder: string, name: string, script: string): string {
  const program = join(folder, name);
  writeFileSync(program, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return program;
}
