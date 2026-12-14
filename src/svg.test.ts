import assert from "node:assert/strict";
import test from "node:test";
import { isSvgPath, normalizeSvgPath, svgPathFromToolArgs } from "./svg.ts";

test("svg path detection", () => {
  assert.equal(isSvgPath("logo.svg"), true);
  assert.equal(isSvgPath("LOGO.SVG"), true);
  assert.equal(isSvgPath("logo.png"), false);
  assert.equal(normalizeSvgPath("./assets/logo.svg"), "assets/logo.svg");
  assert.equal(normalizeSvgPath("/repo/assets/logo.svg", "/repo"), "assets/logo.svg");
  assert.equal(normalizeSvgPath("file:///repo/design/logo.svg", "/repo"), "design/logo.svg");
  assert.equal(normalizeSvgPath("https://example.com/logo.svg", "/repo"), null);
  assert.equal(normalizeSvgPath("/other/logo.svg", "/repo"), null);
  assert.equal(normalizeSvgPath("../logo.svg", "/repo"), null);
  assert.equal(normalizeSvgPath("logo.svg", "/repo/"), "logo.svg");
});

test("extract svg path from tool args", () => {
  assert.equal(svgPathFromToolArgs({ path: "diagram.svg", content: "<svg/>" }, "/repo"), "diagram.svg");
  assert.equal(svgPathFromToolArgs({ file_path: "/repo/icons/a.svg" }, "/repo"), "icons/a.svg");
  assert.equal(svgPathFromToolArgs({ command: "python build.py --out charts/plot.svg" }, "/repo"), null);
  assert.equal(svgPathFromToolArgs({ command: "rm -rf design/logo.svg" }, "/repo"), null);
  assert.equal(svgPathFromToolArgs({ path: "notes.md" }, "/repo"), null);
});
