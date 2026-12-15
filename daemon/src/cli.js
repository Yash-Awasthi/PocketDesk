// pocketdesk list | new [--cwd DIR] [tool] | attach ID | send ID KEYS... | read ID | resize ID COLS ROWS | kill ID
//            pair | record on|off | stop | policy [set KEY 0|1 | reset [KEY|all]]
// Talks to the daemon on 127.0.0.1; the terminals are the same ones the phone and the browser watch.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { VERSION } from "./version.js";

const port = Number(process.env.RH_CLI_PORT) || 4679;
const home = process.env.RH_HOME || path.join(os.homedir(), ".pocketdesk");
const config = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"));
  } catch {
    return {};
  }
})();
const token = process.env.RH_TOKEN || config.token || "";
const daemonPort = Number(process.env.RH_PORT) || Number(config.port) || 8765;

async function call(method, route, body) {
  const r = await fetch(`http://127.0.0.1:${port}${route}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
    body: body && JSON.stringify(body),
  }).catch(() => fail(`PocketDesk is not running on this PC (no answer on port ${port})`));
  if (!r.ok) fail((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
  return r;
}

function fail(msg) {
  console.error(`pocketdesk: ${msg}`);
  process.exit(1);
}

// tmux send-keys names; any other argument is typed as is.
const KEYS = {
  Enter: "\r",
  Tab: "\t",
  Escape: "\x1b",
  Esc: "\x1b",
  BSpace: "\x7f",
  Space: " ",
  Up: "\x1b[A",
  Down: "\x1b[B",
  Right: "\x1b[C",
  Left: "\x1b[D",
  Home: "\x1b[H",
  End: "\x1b[F",
  PageUp: "\x1b[5~",
  PageDown: "\x1b[6~",
  PgUp: "\x1b[5~",
  PgDn: "\x1b[6~",
  Delete: "\x1b[3~",
  DC: "\x1b[3~",
};
function keys(args) {
  return args
    .map(
      (a) =>
        KEYS[a] ??
        (/^C-[a-zA-Z@[\]\\^_]$/.test(a) ? String.fromCharCode(a[2].toUpperCase().charCodeAt(0) & 31) : a),
    )
    .join("");
}

/**
 * The pairing page in this PC's browser: over loopback HTTP (no certificate warning) once that port signs
 * a nonce with the token, which only the daemon can; otherwise over the daemon's own TLS port.
 */
async function pageUrl() {
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"));
  } catch {}
  const main = Number(cfg.port) || 8765,
    local = main + 10,
    nonce = crypto.randomBytes(16).toString("hex");
  const want = crypto.createHmac("sha256", token).update(nonce).digest("hex");
  const got = await fetch(`http://127.0.0.1:${local}/prove?n=${nonce}`, { signal: AbortSignal.timeout(3000) })
    .then((r) => r.text())
    .catch(() => "");
  const k = encodeURIComponent(token);
  return got === want
    ? `http://localhost:${local}/pair?k=${k}`
    : `${cfg.tls?.enabled ? "https" : "http"}://localhost:${main}/pair?k=${k}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** True while something is listening on the loopback port (a refused connection means nothing is). */
function listening(p) {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port: p });
    const done = (v) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(500);
    s.once("connect", () => done(true));
    s.once("timeout", () => done(false));
    s.once("error", () => done(false));
  });
}

/** Runs one PowerShell line; resolves whatever happens (a missing Windows tool is not a stop failure). */
function powershell(script) {
  return new Promise((resolve) => {
    const p = spawn(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { stdio: "ignore", windowsHide: true },
    );
    p.on("exit", () => resolve());
    p.on("error", () => resolve());
  });
}

/**
 * Stops the daemon and proves it stayed stopped. The graceful exit kills terminals and chat sessions;
 * the capture helpers, ffmpeg and the webcam/ADB children are swept here, because they are separate
 * processes that a stop must not leave behind. Then the ports are watched for a few seconds: a task
 * that brings PocketDesk back would make "stopped" a lie, so it is reported as a failure.
 */
async function stop() {
  const ports = [...new Set([daemonPort, daemonPort + 10, port])];
  const was = await listening(daemonPort);
  if (was) await call("POST", "/shutdown").catch(() => {});
  for (let i = 0; i < 60 && (await listening(daemonPort)); i++) await sleep(250);

  if (process.platform === "win32") {
    // End the autostart task first, then take the whole process tree: helpers and ffmpeg are its children.
    const holders = ports
      .map((p) => `Get-NetTCPConnection -State Listen -LocalPort ${p} -ErrorAction SilentlyContinue`)
      .join(";");
    await powershell(
      `schtasks /End /TN PocketDesk 2>$null | Out-Null;` +
        // A socket can outlive its owner, and the stale pid can be reused: a process that started
        // after the socket was created is not its owner. Unique pids, so a dead one is never hit twice.
        `@(${holders}) | ForEach-Object { $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue; if ($p -and $p.StartTime -le $_.CreationTime) { $p.Id } } | Sort-Object -Unique | ForEach-Object { taskkill /T /F /PID $_ 2>$null | Out-Null };` +
        // The PowerShell capture/input helpers run from the data folder, not from the daemon's process tree.
        `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf('${path.join(home, "helpers")}', [StringComparison]::OrdinalIgnoreCase) -ge 0 } |` +
        ` ForEach-Object { taskkill /T /F /PID $_.ProcessId 2>$null | Out-Null }`,
    );
    for (let i = 0; i < 40 && (await Promise.all(ports.map(listening))).some(Boolean); i++) await sleep(250);
  }

  const live = async () =>
    (await Promise.all(ports.map(listening))).map((v, i) => (v ? ports[i] : 0)).filter(Boolean);
  const still = await live();
  if (still.length) fail(`still listening on ${still.join(", ")} — PocketDesk did not stop`);
  // A stop that something re-arms within seconds is not a stop.
  await sleep(3000);
  const again = await live();
  if (again.length)
    fail(
      `PocketDesk came back on ${again.join(", ")} — the scheduled task 'PocketDesk' restarted it (schtasks /End /TN PocketDesk)`,
    );
  console.log(
    was
      ? "stopped: daemon and helpers gone, nothing listening, nothing restarted"
      : "PocketDesk was not running; nothing is listening",
  );
}

const [cmd, id, ...rest] = process.argv.slice(2);
const need = (v, what) => v || fail(`${cmd}: missing ${what}`);

if (cmd === "--version" || cmd === "version") {
  console.log(VERSION);
} else if (cmd === "list") {
  for (const s of await (await call("GET", "/term")).json())
    console.log(`${s.id}\t${s.harnessId}\t${s.cols}x${s.rows}\t${s.cwd}`);
} else if (cmd === "new") {
  const args = process.argv.slice(3);
  const at = args.indexOf("--cwd");
  const cwd = at >= 0 ? args.splice(at, 2)[1] : process.cwd();
  console.log((await (await call("POST", "/term", { harness: args[0] || "shell", cwd })).json()).id);
} else if (cmd === "send") {
  await call("POST", `/term/${need(id, "terminal id")}/in`, { data: keys(rest) });
} else if (cmd === "read") {
  process.stdout.write(await (await call("GET", `/term/${need(id, "terminal id")}/screen`)).text());
} else if (cmd === "resize") {
  await call("POST", `/term/${need(id, "terminal id")}/resize`, {
    cols: Number(rest[0]),
    rows: Number(rest[1]),
  });
} else if (cmd === "kill") {
  await call("POST", `/term/${need(id, "terminal id")}/kill`);
} else if (cmd === "attach") {
  need(id, "terminal id");
  if (!process.stdin.isTTY) fail("attach needs a terminal; use send and read from scripts");
  // This window is the PC side, so the terminal takes its size.
  const size = () =>
    call("POST", `/term/${id}/resize`, { cols: process.stdout.columns, rows: process.stdout.rows });
  await size();
  process.stdout.on("resize", size);
  const stream = (await call("GET", `/term/${id}/stream`)).body;
  process.stdin.setRawMode(true);
  // Ctrl+] leaves the terminal running, as telnet's escape does. PowerShell turns on win32-input-mode,
  // after which keys arrive as ESC[Vk;Sc;Char;Down;Ctrl;Repeat_ and Ctrl+] is char 29.
  const DETACH = /\x1d|\x1b\[\d*;\d*;29;1;\d*;\d*_/; // eslint-disable-line no-control-regex -- matching raw terminal bytes is the point
  process.stdin.on("data", (d) => {
    const m = DETACH.exec(d.toString("latin1"));
    if (!m) return call("POST", `/term/${id}/in`, { data: d.toString() });
    if (m.index > 0) call("POST", `/term/${id}/in`, { data: d.subarray(0, m.index).toString() });
    done("detached");
  });
  // Modes the shell switched on in this window (win32 input, focus reports) must not outlive it.
  const done = (why) => {
    process.stdin.setRawMode(false);
    process.stdout.write(`\x1b[?9001l\x1b[?1004l\r\n[pocketdesk: ${why}]\r\n`);
    process.exit(0);
  };
  process.stdout.write("\x1b[2J\x1b[H");
  for await (const chunk of stream) process.stdout.write(chunk);
  done("terminal ended");
} else if (cmd === "pair") {
  // A bare TTY has no browser for the pairing page, so the QR is drawn here.
  const { link } = await (await call("GET", "/pair")).json();
  if (!link) fail("the daemon has no pairing link yet; try again in a few seconds");
  // The page vendor copy is CommonJS inside an ESM package, so it is run as a plain script here.
  const mod = { exports: {} };
  new Function(
    "module",
    "exports",
    fs.readFileSync(new URL("../public/vendor/qrcode.min.js", import.meta.url), "utf8"),
  )(mod, mod.exports);
  const qr = mod.exports(0, "L");
  qr.addData(link);
  qr.make();
  // Light modules are drawn, two rows per line, so the code scans on the usual dark terminal.
  const n = qr.getModuleCount(),
    quiet = 2;
  const light = (r, c) => r < 0 || c < 0 || r >= n || c >= n || !qr.isDark(r, c);
  for (let r = -quiet; r < n + quiet; r += 2) {
    let line = "";
    for (let c = -quiet; c < n + quiet; c++)
      line += [" ", "▄", "▀", "█"][(light(r, c) ? 2 : 0) + (light(r + 1, c) ? 1 : 0)];
    console.log(line);
  }
  console.log(
    `\nScan with the PocketDesk app. If the code does not fit, widen the terminal or open this on the phone:\n${link}`,
  );
  // A desktop session also gets the settings page. Windows has its launcher for that.
  if (
    process.platform === "darwin" ||
    (process.platform === "linux" && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY))
  ) {
    const url = await pageUrl();
    spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { detached: true, stdio: "ignore" })
      .on("error", () => {})
      .unref();
  }
} else if (cmd === "--status" || cmd === "status") {
  const { statusLines } = await import("./status.js");
  for (const line of await statusLines()) console.log(line);
} else if (cmd === "doctor") {
  // Every probe prints with its result and the fix, so a script reads the same report a human does.
  const { diagnose } = await import("./doctor.js");
  const report = await diagnose({ tls: config.tls });
  const checks = report.checks.map((c) => ({
    name: c.name,
    ok: c.ok,
    detail: c.detail,
    fix: c.hint ?? null,
  }));
  if (id === "--json" || rest.includes("--json")) {
    console.log(JSON.stringify({ ok: report.ok, problems: report.problems, checks }, null, 2));
  } else {
    for (const c of checks)
      console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}${c.fix ? ` (fix: ${c.fix})` : ""}`);
    console.log(
      report.ok
        ? "doctor: all probes passed"
        : `doctor: ${report.problems.length} problem(s): ${report.problems.join(", ")}`,
    );
  }
  process.exit(report.ok ? 0 : 1);
} else if (cmd === "manifests") {
  if (id !== "validate") fail("manifests: say validate [file|dir]");
  const { validateManifest, builtinDir } = await import("./registry.js");
  const target = rest[0] || builtinDir;
  if (!fs.existsSync(target)) fail(`manifests validate: no such file or directory: ${target}`);
  const files = fs.statSync(target).isDirectory()
    ? fs
        .readdirSync(target)
        .filter((f) => f.endsWith(".json"))
        .sort()
        .map((f) => path.join(target, f))
    : [target];
  let bad = 0;
  for (const file of files) {
    const name = path.basename(file);
    let m;
    try {
      m = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      console.error(`${name}: json: ${e.message}`);
      bad++;
      continue;
    }
    const r = validateManifest(m, name);
    // A warning never fails the run; an error does.
    for (const w of r.warnings) console.error(w);
    for (const e of r.errors) console.error(e);
    if (!r.ok) bad++;
  }
  if (bad) {
    console.error(`manifests validate: ${bad} manifest(s) with problems`);
    process.exit(1);
  }
  console.log(`ok: ${files.length} manifest(s)`);
} else if (cmd === "agent") {
  if (id !== "compat") fail("agent: say compat <id>");
  const agentId = need(rest[0], "agent id");
  const { loadManifests, registry, versionProbe, checkCompat, guiPath } = await import("./registry.js");
  loadManifests();
  const m = registry.get(agentId);
  if (!m) fail(`agent compat: unknown agent: ${agentId}`);
  console.log(`agent: ${agentId}`);
  if (m.adapter === "gui") {
    const p = guiPath(m);
    const exists = Boolean(p && fs.existsSync(p));
    console.log(`installed: ${exists ? "yes" : "no"}`);
    console.log("version: not installed");
    if (p) console.log(`path: ${p}`);
    console.log(`found: ${exists ? p : "none"}`);
    console.log(`expected: ${m.compat?.minVersion || "any"}`);
    console.log("compat: unknown");
    process.exit(exists ? 0 : 1);
  }
  const probe = await versionProbe(m);
  const c = checkCompat(m, probe.code === 0 ? probe.out : "");
  console.log(`installed: ${c.installed ? "yes" : "no"}`);
  console.log(`version: ${c.version}`);
  console.log(`found: ${c.found}`);
  console.log(`expected: ${c.expected}`);
  console.log(`compat: ${c.installed ? (c.ok ? "ok" : "mismatch") : "unknown"}`);
  process.exit(c.installed && c.ok ? 0 : 1);
} else if (cmd === "policy") {
  const { runPolicy } = await import("./policy_cli.js");
  const r = runPolicy([id, ...rest]);
  for (const line of r.out) console.log(line);
  process.exit(r.code);
} else if (cmd === "stop") {
  await stop();
} else if (cmd === "record") {
  const flag = path.join(home, "record-sessions");
  if (id === "on") fs.writeFileSync(flag, "");
  else if (id === "off") fs.rmSync(flag, { force: true });
  else fail("record: say on or off");
  console.log(
    `session recording ${fs.existsSync(flag) ? "on" : "off"}: terminals are saved to ${path.join(home, "recordings")}`,
  );
} else if (cmd === "redmode") {
  if (id !== "on" && id !== "off") fail("redmode: say on or off");
  const file = path.join(home, "config.json");
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  cfg.redMode = id === "on";
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  console.log(`redmode: ${cfg.redMode ? "on" : "off"} — applies when the daemon next starts`);
  if (cfg.redMode) {
    // Turning the switch on is not the same as the bypass working: say what is still missing.
    const { redModeGaps } = await import("./status.js");
    const gaps = redModeGaps(true);
    if (gaps.length) console.log(`warning: ${gaps.join("; ")}; install.ps1 -Protected, or daemon\\scripts\\install-service.ps1 -Protected, fixes it`);
  }
} else {
  fail(`unknown command: ${cmd}`);
}
