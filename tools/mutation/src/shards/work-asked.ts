import { VARIABLE_OF_WRONG_CHANGES } from "@boros/kernel";
import type { PlaceOfPart } from "../preparation/preparation-part.ts";
import { partFromOption, type Shard, shardFromOption, startedShardsFromOption } from "./shard.ts";

export type PartToPrepare = { readonly part: PlaceOfPart; readonly folder: string };

export type PreparedShard = { readonly shard: Shard; readonly folder: string };

export type WorkAsked =
  | { readonly kind: "try again" }
  | { readonly kind: "count the needed shards"; readonly startedShards: number }
  | ({ readonly kind: "prepare a part" } & PartToPrepare)
  | ({ readonly kind: "try with prepared parts" } & PreparedShard)
  | { readonly kind: "try"; readonly shard: Shard | undefined };

type OptionsOfWork = {
  readonly again?: boolean | undefined;
  readonly since?: string | undefined;
  readonly patch?: string | undefined;
  readonly shard?: string | undefined;
  readonly prepare?: string | undefined;
  readonly prepared?: string | undefined;
  readonly "needed-of"?: string | undefined;
};

const OPTIONS_THAT_NAME_OTHER_WORK = ["since", "patch", "shard", "prepare", "prepared", "needed-of"] as const;

function refuseOtherWorkBesideAgain(options: OptionsOfWork): void {
  const others = OPTIONS_THAT_NAME_OTHER_WORK.filter((name) => options[name] !== undefined);
  if (others.length === 0) return;
  throw new Error(
    `--again tries only the wrong changes that the variable ${VARIABLE_OF_WRONG_CHANGES} names, so it does not go with ${others.map((name) => `--${name}`).join(", ")}.`,
  );
}

export function workAskedByOptions(options: OptionsOfWork): WorkAsked {
  if (options.again) {
    refuseOtherWorkBesideAgain(options);
    return { kind: "try again" };
  }
  const shard = shardFromOption(options.shard);
  const part = partFromOption(options.prepare);
  const folder = options.prepared;
  const startedShards = startedShardsFromOption(options["needed-of"]);
  if (startedShards !== undefined) {
    if (shard !== undefined || part !== undefined)
      throw new Error(
        "--needed-of only says how many shards the change needs, so it does not go with --shard or --prepare: give --needed-of <n>, alone or with --prepared <folder>, and then --shard <i>/<needed> or --prepare <i>/<needed> in other calls, with the number that it says.",
      );
    return { kind: "count the needed shards", startedShards };
  }
  if (part !== undefined && shard !== undefined)
    throw new Error(
      "--prepare tries no wrong change, so it does not go with --shard: give --prepare <i>/<n> --prepared <folder> to write a part, and --shard <i>/<n> --prepared <folder> in another call to use the parts.",
    );
  if (part !== undefined) {
    if (folder === undefined)
      throw new Error(
        "--prepare needs a folder to write its part in: give --prepare <i>/<n> --prepared <folder>.",
      );
    return { kind: "prepare a part", part, folder };
  }
  if (folder === undefined) return { kind: "try", shard };
  if (shard === undefined)
    throw new Error(
      "--prepared names the folder of the prepared parts, and does nothing alone: give it with --prepare <i>/<n>, which writes a part there, with --shard <i>/<n>, which uses the parts there, or with --needed-of <n>, which leaves out what the verdicts kept there spare.",
    );
  return { kind: "try with prepared parts", shard, folder };
}
