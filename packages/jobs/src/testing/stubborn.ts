import { textOnceWritten, waitUntil } from "./sleepers.ts";

const NODE_THAT_IGNORES_THE_SIGNAL = `
  process.on("SIGTERM", () => {});
  require("node:fs").writeFileSync(process.argv[1], process.pid + "\\n");
  setInterval(() => {}, 1000);
`;

const SHELL_THAT_IGNORES_THE_SIGNAL = `
  trap "" TERM
  mkfifo "$0.fifo"
  exec 3<>"$0.fifo"
  echo $$ > "$0"
  read -r never_written <&3
`;

export function startStubbornNodeScript(pidFile: string): string {
  const args = JSON.stringify(["-e", NODE_THAT_IGNORES_THE_SIGNAL, pidFile]);
  return `require("node:child_process").spawn(process.execPath, ${args}, { detached: true, stdio: "ignore" });`;
}

export function startStubbornShellScript(pidFile: string): string {
  const args = JSON.stringify(["-c", SHELL_THAT_IGNORES_THE_SIGNAL, pidFile]);
  return `require("node:child_process").spawn("/bin/sh", ${args}, { detached: true, stdio: "ignore" });`;
}

export async function pidWrittenIn(pidFile: string): Promise<number> {
  await waitUntil(() => textOnceWritten(pidFile).endsWith("\n"));
  return Number(textOnceWritten(pidFile));
}
