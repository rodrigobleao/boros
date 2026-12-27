import { GateSpecSchema, RunRequestSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { z } from "zod";
import { adaptersOverFolder } from "./adapters-over-folder.ts";

const AskedSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("run"), request: RunRequestSchema }),
  z.object({
    kind: z.literal("gates"),
    request: z.object({
      ref: z.object({ stream: StreamIdSchema, id: EffectIdSchema }),
      workspace: z.object({ stream: StreamIdSchema, path: z.string() }),
      repository: z.string(),
      gates: z.array(GateSpecSchema),
      environment: z.record(z.string(), z.string()),
    }),
  }),
]);

const [folder = "", written = ""] = process.argv.slice(2);
const { runtime, gates } = adaptersOverFolder(folder);
const asked = AskedSchema.parse(JSON.parse(written));
if (asked.kind === "run") await runtime.start(asked.request);
else await gates.runRound(asked.request);
