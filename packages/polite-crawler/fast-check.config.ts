/**
 * This file is the setup of each test file of the mutation lane. It gives each property test of fast-check one fixed seed.
 * Thus each mutant sees the same cases, and two runs of one tree give the same score.
 *
 * To examine other cases, set the variable `FC_SEED` to a different integer for one run.
 */
import * as fc from "fast-check";

/** The seed of the property tests when the variable `FC_SEED` is not set. */
export const PROPERTY_SEED = 20_261_229;

const fromEnv = process.env["FC_SEED"];
const seed = fromEnv === undefined || fromEnv === "" ? PROPERTY_SEED : Number(fromEnv);
if (!Number.isSafeInteger(seed)) throw new Error(`FC_SEED is not an integer: ${fromEnv}`);
fc.configureGlobal({ seed });
