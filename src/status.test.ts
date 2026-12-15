import assert from "node:assert/strict";
import test from "node:test";
import { settleStatus } from "./status.ts";

test("settleStatus distinguishes done, waiting, error and stopped", () => {
  assert.equal(settleStatus([{ role: "assistant", stopReason: "stop" }], false), "done");
  assert.equal(
    settleStatus(
      [
        { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", name: "ask_user" }] },
        { role: "toolResult", toolName: "ask_user" },
      ],
      false,
    ),
    "waiting",
  );
  assert.equal(settleStatus([{ role: "assistant", stopReason: "error" }], false), "error");
  assert.equal(settleStatus([{ role: "assistant", stopReason: "aborted" }], false), "stopped");
  assert.equal(settleStatus([{ role: "assistant", stopReason: "stop" }], true), "stopped");
});
