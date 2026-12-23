import { StreamIdSchema } from "@boros/kernel";
import { describeCodeMap } from "./code-map-contract.ts";
import { TEST_PROJECT } from "./projects.ts";
import { FakeWorld } from "./world.ts";

const stream = StreamIdSchema.parse("stream-1");
/** A stream whose workspace this world never made ready. */
const elsewhere = StreamIdSchema.parse("stream-2");

describeCodeMap("the world in memory", async (files) => {
  const world = new FakeWorld();
  for (const [path, content] of Object.entries(files)) world.memory.repository.land(path, content);
  const workspace = await world.prepare(TEST_PROJECT, stream);
  return {
    codeMap: world,
    project: TEST_PROJECT,
    workspace,
    missing: { stream: elsewhere, path: `memory://${elsewhere}` },
    write: (path, content) => world.memory.write(workspace.path, path, content),
    held: () => Object.fromEntries(world.memory.filesIn(workspace.path) ?? []),
  };
});
