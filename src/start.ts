import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
if (!existsSync(join(root, "dist", "client", "index.html"))) {
  const build = spawn(process.execPath, [join(root, "scripts", "build.mjs")], { stdio: "inherit" });
  await new Promise<void>((resolve, reject) => {
    build.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("Client build failed."))));
  });
}

const daemonPort = Number(process.env["TAU_DAEMON_PORT"] ?? 8605);
const daemonRunning = await fetch(`http://127.0.0.1:${daemonPort}/sessions`).then((r) => r.ok, () => false);
const daemon = daemonRunning
  ? undefined
  : spawn(process.execPath, [join(root, "src", "daemon.ts")], { stdio: "inherit" });
let stopping = false;
function stop(): void {
  if (stopping) return;
  stopping = true;
  daemon?.kill("SIGTERM");
  setTimeout(() => process.exit(0), daemon ? 200 : 0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
daemon?.on("exit", (code) => {
  if (!stopping) {
    console.error(`tau daemon exited (${code ?? "signal"})`);
    process.exit(code ?? 1);
  }
});

await import("./server.ts");
