import assert from "node:assert/strict";
import test from "node:test";
import { formatTokenRate, tokensPerSecond } from "./tokenRate.ts";

test("tokensPerSecond needs enough time and characters", () => {
  assert.equal(tokensPerSecond(0, 1000), null);
  assert.equal(tokensPerSecond(400, 200), null);
  assert.equal(tokensPerSecond(400, 1000), 100);
});

test("formatTokenRate rounds whole numbers at 100+ and keeps one decimal below", () => {
  assert.equal(formatTokenRate(null), "");
  assert.equal(formatTokenRate(0), "");
  assert.equal(formatTokenRate(42.34), "42.3 tok/s");
  assert.equal(formatTokenRate(123.6), "124 tok/s");
});
