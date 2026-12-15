// Installs tau as two macOS LaunchAgents: a session daemon and a web gateway.
// Each starts at login and restarts on crash; restarting the gateway leaves live sessions alone.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const plistDir = join(homedir(), "Library", "LaunchAgents");
const logDir = join(homedir(), "Library", "Logs", "tau");
const domain = `gui/${process.getuid()}`;

const baseEnv = {
  PATH: `${dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  HOME: homedir(),
};
for (const key of ["TAU_HOST", "TAU_ALLOWED_HOST", "TAU_PORT", "TAU_DAEMON_PORT", "TAU_DATA_DIR"]) {
  if (process.env[key]) baseEnv[key] = process.env[key];
}

const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function service(label, script, logName) {
  const envXml = Object.entries(baseEnv)
    .map(([k, v]) => `    <key>${escape(k)}</key>\n    <string>${escape(v)}</string>`)
    .join("\n");
  const log = join(logDir, logName);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escape(process.execPath)}</string>
    <string>${escape(join(root, "src", script))}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${escape(root)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${envXml}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${escape(log)}</string>
  <key>StandardErrorPath</key>
  <string>${escape(log)}</string>
</dict>
</plist>
`;
}

function bootout(label) {
  try {
    execFileSync("launchctl", ["bootout", `${domain}/${label}`], { stdio: "ignore" });
  } catch {
    // not loaded
  }
}

if (!existsSync(join(root, "dist", "client", "index.html"))) {
  execFileSync(process.execPath, [join(root, "scripts", "build.mjs")], { stdio: "inherit" });
}

mkdirSync(plistDir, { recursive: true });
mkdirSync(logDir, { recursive: true });

// One service is now split into two; drop the old combined agent.
bootout("dev.tau");
rmSync(join(plistDir, "dev.tau.plist"), { force: true });

const daemonLabel = "dev.tau.daemon";
const webLabel = "dev.tau.web";
for (const label of [daemonLabel, webLabel]) bootout(label);
writeFileSync(join(plistDir, `${daemonLabel}.plist`), service(daemonLabel, "daemon.ts", "daemon.log"));
writeFileSync(join(plistDir, `${webLabel}.plist`), service(webLabel, "server.ts", "web.log"));

execFileSync("launchctl", ["bootstrap", domain, join(plistDir, `${daemonLabel}.plist`)], { stdio: "inherit" });

const daemonPort = process.env["TAU_DAEMON_PORT"] ?? "8605";
let daemonUp = false;
for (let i = 0; i < 100; i++) {
  try {
    const res = await fetch(`http://127.0.0.1:${daemonPort}/sessions`);
    if (res.ok) {
      daemonUp = true;
      break;
    }
  } catch {
    // still starting
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
}
if (!daemonUp) console.error(`warning: daemon not responding on port ${daemonPort} yet`);

execFileSync("launchctl", ["bootstrap", domain, join(plistDir, `${webLabel}.plist`)], { stdio: "inherit" });
console.log(`Installed ${daemonLabel} and ${webLabel}`);
