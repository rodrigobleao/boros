const MARK_OF_AN_AGENT_SHELL = "CLAUDECODE";
const MARK_OF_A_SANDBOXED_COMMAND = "SANDBOX_RUNTIME";

export function isInsideARun(environment: Readonly<Record<string, string | undefined>>): boolean {
  return (
    environment[MARK_OF_AN_AGENT_SHELL] !== undefined &&
    environment[MARK_OF_A_SANDBOXED_COMMAND] !== undefined
  );
}
