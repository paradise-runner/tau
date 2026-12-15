import assert from "node:assert/strict";
import test from "node:test";
import { hostAllowed, originAllowed } from "./auth.ts";

test("host and origin checks block browser attacks but allow phone access", () => {
  assert.equal(hostAllowed("127.0.0.1:8604"), true);
  assert.equal(hostAllowed("localhost:8604"), true);
  assert.equal(hostAllowed("192.168.1.20:8604"), true);
  assert.equal(hostAllowed("[::1]:8604"), true);
  assert.equal(hostAllowed("evil.com:8604"), false);
  process.env["TAU_ALLOWED_HOST"] = "mac.tail123.ts.net";
  assert.equal(hostAllowed("mac.tail123.ts.net:8604"), true);
  assert.equal(hostAllowed("other.tail123.ts.net:8604"), false);
  delete process.env["TAU_ALLOWED_HOST"];
  assert.equal(hostAllowed(""), false);

  assert.equal(originAllowed(undefined, "127.0.0.1:8604"), true);
  assert.equal(originAllowed("http://192.168.1.20:8604", "192.168.1.20:8604"), true);
  assert.equal(originAllowed("http://evil.com", "192.168.1.20:8604"), false);
  assert.equal(originAllowed("null", "127.0.0.1:8604"), false);
  assert.equal(originAllowed("http://127.0.0.1:8604", "192.168.1.20:8604"), false);
});

