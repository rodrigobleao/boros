import * as fc from "fast-check";

const SEED_VARIABLE = "BOROS_MUTATION_SEED";

const LEAST_SEED = -2_147_483_648;

const GREATEST_SEED = 2_147_483_647;

const WHOLE_NUMBER = /^-?\d+$/;

function seedFromVariable(given: string): number {
  const seed = Number(given);
  if (!WHOLE_NUMBER.test(given) || seed < LEAST_SEED || seed > GREATEST_SEED)
    throw new Error(
      `${SEED_VARIABLE} holds "${given}", which fast-check cannot take as a seed. Give a whole number from ${LEAST_SEED} to ${GREATEST_SEED}, or take the variable out to have new inputs drawn on every run.`,
    );
  return seed;
}

fc.configureGlobal({ ...fc.readConfigureGlobal(), seed: seedFromVariable(process.env[SEED_VARIABLE] ?? "") });
