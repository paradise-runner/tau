import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isLoopbackHost } from "./auth.ts";

const host = process.env["TAU_HOST"] ?? "127.0.0.1";
if (!isLoopbackHost(host) && (process.env["TAU_TOKEN"] ?? "") === "") {
  console.error("tau: TAU_HOST is not a loopback address; set TAU_TOKEN to a shared secret before exposing tau on the network.");
  process.exit(1);
}

const root = join(import.meta.dirname, "..");
if (!existsSync(join(root, "dist", "client", "index.html"))) {
  const build = spawn(process.execPath, [join(root, "scripts", "build.mjs")], { stdio: "inherit" });
  await new Promise<void>((resolve, reject) => {
    build.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("Client build failed."))));
  });
}

const daemon = spawn(process.execPath, [join(root, "src", "daemon.ts")], { stdio: "inherit" });
let stopping = false;
function stop(): void {
  if (stopping) return;
  stopping = true;
  daemon.kill("SIGTERM");
  setTimeout(() => process.exit(0), 200);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
daemon.on("exit", (code) => {
  if (!stopping) {
    console.error(`tau daemon exited (${code ?? "signal"})`);
    process.exit(code ?? 1);
  }
});

await import("./server.ts");
