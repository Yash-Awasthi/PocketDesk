// RedMode: the config switch, the --status line, and the CLI toggle.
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
  // 1. Off by default with nothing set.
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({}));
  check("redMode defaults off", loadIn() === false);

  // 2. RH_RED_MODE=1 arms it for the run.
  check("RH_RED_MODE=1 arms redMode", loadIn({ RH_RED_MODE: "1" }) === true);

  // 3. RH_RED_MODE=0 disarms it even when the config says on.
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ redMode: true }));
  check("RH_RED_MODE=0 disarms redMode", loadIn({ RH_RED_MODE: "0" }) === false);

  // 4. saveConfig persists it.
  process.env.RH_HOME = home;
  const { saveConfig } = await import("../src/config.js");
  const tls = { enabled: false, cert: path.join(home, "cert.pem"), key: path.join(home, "key.pem") };
  saveConfig({
    port: 18766,
    token: "redmode-token",
    tls,
    iroh: { enabled: false, relays: [] },
    redMode: true,
  });
  const saved = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"));
  check("saveConfig persists redMode", saved.redMode === true);

  // 5. --status reports the switch.
  const { statusLines } = await import("../src/status.js");
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ port: 18766, redMode: true }));
  const on = await statusLines();
  check("status says redmode is on", on.some((l) => l.startsWith("redmode: on")));
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ port: 18766, redMode: false }));
  const off = await statusLines();
  check("status says redmode is off", off.some((l) => l.startsWith("redmode: off")));

  // 6. The CLI toggle flips config.json, and warns when the install cannot carry the bypass.
  const cli = (flag) =>
    execFileSync(process.execPath, ["src/cli.js", "redmode", flag], {
      cwd: daemon,
      env: { ...process.env, RH_HOME: home },
      encoding: "utf8",
    });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ port: 18766 }));
  const warmed = cli("on");
  check(
    "cli redmode on sets config.json",
    JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).redMode === true,
  );
  const degraded = on.some((l) => l.startsWith("redmode: on but degraded"));
  check(
    "cli redmode on warns exactly when the install cannot carry the bypass",
    /warning:/.test(warmed) === degraded && (!degraded || /install\.ps1 -Protected/.test(warmed)),
  );
  const offWords = cli("off");
  check("cli redmode off has no warning", !/warning:/.test(offWords));
  cli("off");
  check(
    "cli redmode off clears config.json",
    JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).redMode === false,
  );
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}

finish();
