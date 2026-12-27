import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GateRequest, type GateSpec, GateSpecSchema } from "@boros/application";
import type { ExecSpec, ExecWrapper } from "@boros/jobs";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";

const STREAM = StreamIdSchema.parse("stream-1");

export function makeTemporaryFolder(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "boros-gates-evidence-")));
}

export function roundOfGates(folder: string, gates: readonly GateSpec[], id = "round-1"): GateRequest {
  const ref = { stream: STREAM, id: EffectIdSchema.parse(id) };
  const workspace = { stream: STREAM, path: folder };
  return { ref, workspace, repository: "/repositories/shop.git", gates, environment: {} };
}

export function gateOfNode(script: string, timeoutMs = 20_000): GateSpec {
  return GateSpecSchema.parse({ name: "tests", command: ["node", "-e", script], timeoutMs });
}

export function heldByShell(script: string): ExecWrapper {
  return (spec: ExecSpec) => ({
    ...spec,
    program: "/bin/sh",
    args: ["-c", script, "sh", spec.program, ...spec.args],
  });
}
