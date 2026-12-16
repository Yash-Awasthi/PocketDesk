// RedMode is native: no switch, no separate standard mode; --status and the CLI always report it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { check, finish, REPO } from "./helpers.mjs";

const daemon = path.join(REPO, "daemon");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "rh-redmode-"));

// loadConfig caches the config dir at import time, so each read runs in a child process.
const loadIn = (env = {}) => {
  const e = { ...process.env, RH_HOME: home, RH_PORT: "18766", RH_TOKEN: "redmode-token" };
  delete e.RH_RED_MODE;
  Object.assign(e, env);
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'const c=await import("./src/config.js"); process.stdout.write(JSON.stringify({ redMode: c.loadConfig().redMode }))',
    ],
    { cwd: daemon, env: e, encoding: "utf8" },
  );
  return JSON.parse(out).redMode;
};

try {
  // 1. Always on, even with an empty or explicitly off config and no env.
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({}));
  check("redMode is on by default", loadIn() === true);
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ redMode: false }));
  check("redMode stays on when config says off", loadIn() === true);
  check("RH_RED_MODE=0 does not disarm redMode", loadIn({ RH_RED_MODE: "0" }) === true);

  // 2. saveConfig writes it as on.
  process.env.RH_HOME = home;
  const { saveConfig } = await import("../src/config.js");
  const tls = { enabled: false, cert: path.join(home, "cert.pem"), key: path.join(home, "key.pem") };
  saveConfig({
    port: 18766,
    token: "redmode-token",
    tls,
    iroh: { enabled: false, relays: [] },
    redMode: false,
  });
  const saved = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"));
  check("saveConfig always persists redMode on", saved.redMode === true);

  // 3. --status always reports the native RedMode, never an off mode.
  const { statusLines } = await import("../src/status.js");
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ port: 18766, redMode: false }));
  const lines = await statusLines();
  const line = lines.find((l) => l.startsWith("redmode:"));
  check("status reports redmode on", line && line.startsWith("redmode: on"));
  check("status has no off mode", !lines.some((l) => l.includes("redmode: off")));

  // 4. The CLI reports RedMode and warns exactly when the install cannot carry the gating.
  const cli = (args) =>
    execFileSync(process.execPath, ["src/cli.js", "redmode", ...args], {
      cwd: daemon,
      env: { ...process.env, RH_HOME: home },
      encoding: "utf8",
    });
  const armed = cli([]);
  check("cli redmode says it is always armed", /always armed/.test(armed));
  const degraded = line.startsWith("redmode: on but degraded");
  check(
    "cli warning matches the status gaps",
    /warning:/.test(armed) === degraded && (!degraded || /install\.ps1 -Protected/.test(armed)),
  );
  let refused = false;
  try {
    cli(["off"]);
  } catch {
    refused = true;
  }
  check("cli redmode off is refused", refused);
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}

finish();
