import { writeFileSync } from "node:fs";
import { join } from "node:path";

export type HeldGate = {
  readonly gates: readonly { readonly name: string; readonly command: readonly string[] }[];
  readonly starts: string;
  readonly letGo: string;
};

export function writeGateHeldUntilLetGo(folder: string): HeldGate {
  const program = join(folder, "held-gate.mjs");
  const starts = join(folder, "starts-of-held-gate");
  const letGo = join(folder, "let-go");
  writeFileSync(
    program,
    [
      'import { appendFileSync, existsSync } from "node:fs";',
      'import { setTimeout as sleep } from "node:timers/promises";',
      `appendFileSync(${JSON.stringify(starts)}, \`\${process.pid}\\n\`);`,
      `while (existsSync(${JSON.stringify(starts)}) && !existsSync(${JSON.stringify(letGo)})) await sleep(10);`,
    ].join("\n"),
  );
  return { gates: [{ name: "held", command: [process.execPath, program] }], starts, letGo };
}
