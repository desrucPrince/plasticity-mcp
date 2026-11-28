import assert from "node:assert/strict";
import { test } from "node:test";

import { measurePolyhedronClearance } from "../../src/plasticity/body-clearance.ts";
import { checkCase } from "./check.ts";
import { FAMILIES } from "./families.ts";

// A small fixed slice of the proof (scripts/clearance-proof/run.ts runs the full one).
for (const family of Object.keys(FAMILIES)) {
  test(`body clearance agrees with the exact reference: ${family}`, () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const outcome = checkCase(FAMILIES[family]!(seed), measurePolyhedronClearance);
      assert.deepEqual(outcome.failures, [], `${family} seed ${seed}`);
    }
  });
}
