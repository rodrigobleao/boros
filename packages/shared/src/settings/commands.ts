import { z } from "zod";

/** `commands`: which commands ask for confirmation. */
export const commandsSection = z.object({
  confirm: z.array(z.enum(["bite", "eat", "shed", "evolve", "coil", "hatch"])),
});
