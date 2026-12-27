import { build } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";
import { writeIcons } from "./make-icons.mjs";

const out = "dist/client";
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: ["src/client/main.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  outfile: `${out}/app.js`,
  logLevel: "info",
});
await cp("src/client/index.html", `${out}/index.html`);
await cp("src/client/styles.css", `${out}/styles.css`);
await cp("src/client/manifest.webmanifest", `${out}/manifest.webmanifest`);
await cp("design/logo.svg", `${out}/favicon.svg`);
await cp("design/tau-logo.svg", `${out}/tau-logo.svg`);
writeIcons(out);
