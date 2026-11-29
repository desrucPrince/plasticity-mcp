import assert from "node:assert/strict";
import { test } from "node:test";

import { measureRoundClearance } from "../../src/plasticity/body-clearance-round.ts";
import { checkRoundCase } from "./round-check.ts";
import { ROUND_FAMILIES } from "./round-families.ts";

// A small fixed slice of the round proof (scripts/clearance-proof/round-run.ts runs the full one).
for (const family of Object.keys(ROUND_FAMILIES)) {
  test(`round clearance agrees with construction and polygon bracket: ${family}`, () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const outcome = checkRoundCase(ROUND_FAMILIES[family]!(seed), measureRoundClearance, { bracketSegments: 48, metamorphic: true });
      assert.deepEqual(outcome.failures, [], `${family} seed ${seed}`);
    }
  });
}
