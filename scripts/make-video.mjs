// Renders design/video.html frame-by-frame into the product video + poster.
// Needs ffmpeg and Playwright (global install is fine).
import { spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FPS = 30;
const DURATION = 34; // keep in sync with the last scene end in design/video.html
const OUT = join(root, "site/assets/tau-demo.mp4");
const POSTER = join(root, "site/assets/tau-demo-poster.png");
const GIF = join(root, "site/assets/tau-demo.gif");
const POSTER_T = 2.6;

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    // shortcut: relies on the Homebrew global install, use a local devDependency if this moves to CI
    return await import("/opt/homebrew/lib/node_modules/playwright/index.mjs");
  }
}

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(join(root, "design/video.html")).href);
await page.evaluate(() => window.__ready);

await mkdir(dirname(OUT), { recursive: true });
const ffmpeg = spawn("ffmpeg", [
  "-y", "-loglevel", "error",
  "-f", "image2pipe", "-framerate", String(FPS), "-i", "-",
  "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "24", "-preset", "slow",
  "-movflags", "+faststart", OUT,
], { stdio: ["pipe", "inherit", "inherit"] });
const encoded = new Promise((resolve, reject) => {
  ffmpeg.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))));
});

const total = FPS * DURATION;
for (let i = 0; i < total; i++) {
  const t = i / FPS;
  await page.evaluate((time) => window.seek(time), t);
  const frame = await page.screenshot({ type: "png" });
  if (Math.abs(t - POSTER_T) < 0.5 / FPS) {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(POSTER, frame);
  }
  if (!ffmpeg.stdin.write(frame)) await new Promise((r) => ffmpeg.stdin.once("drain", r));
  if (i % 60 === 0) console.log(`frame ${i}/${total}`);
}
ffmpeg.stdin.end();
await encoded;
await browser.close();

const run = (cmd, args) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, { stdio: "inherit" });
  p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
});
const palette = join(root, "site/assets/.tau-demo-palette.png");
const filter = "fps=24,scale=720:-1:flags=lanczos";
await run("ffmpeg", ["-y", "-loglevel", "error", "-i", OUT, "-vf", `${filter},palettegen=stats_mode=diff`, palette]);
await run("ffmpeg", ["-y", "-loglevel", "error", "-i", OUT, "-i", palette, "-lavfi", `${filter}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, GIF]);
await rm(palette);
console.log(`wrote ${OUT}, ${GIF} and ${POSTER}`);
