/** clippy bridge — PocketDesk side of the bundled clippy keystroke recorder. */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
import { profileRoot } from "./profile.js";

const CLIPPY_EXE = path.join(
  path.dirname(path.dirname(fileURLToPath(import.meta.url))),
  "clippy",
  "clippy.exe",
);
const TASK = "Clippy";
const CAPTURE_NAME = "clippy_capture.json";
const HISTORY_NAME = "clippy_history.json";

/** One machine-wide Clippy folder on Windows so every PocketDesk endpoint shares one capture stream. */
export function clippyDataDir() {
  if (process.platform === "win32") {
    return path.join(process.env.ProgramData || "C:\\ProgramData", "PocketDesk", "clippy");
  }
  return path.join(profileRoot(), "clippy");
}

let elevatedCache = null;
function isElevated() {
  if (elevatedCache !== null) return elevatedCache;
  try {
    const out = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
      ],
      { encoding: "utf8", windowsHide: true },
    );
    return (elevatedCache = /^true$/i.test(String(out).trim()));
  } catch {
    return (elevatedCache = false);
  }
}

function xmlTag(xml, tag) {
  const m = String(xml || "").match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m ? m[1] : "";
}

function xmlUnescape(s) {
  return String(s)
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

const stripQuotes = (s) =>
  String(s)
    .trim()
    .replace(/^"+|"+$/g, "");

/** Compare task paths as Windows paths, regardless of the host the daemon runs on. */
function normalizeTaskPath(p) {
  let s = stripQuotes(p).replace(/\//g, "\\").replace(/\\+/g, "\\");
  if (s.length > 3) s = s.replace(/\\+$/, "");
  return s.toLowerCase();
}

function taskDirFromArgs(args) {
  const m = String(args || "").match(/--dir(?:\s+|=)(?:"([^"]*)"|'([^']*)'|(\S+))/i);
  return m ? m[1] || m[2] || m[3] || "" : "";
}

function sameDir(a, b) {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * History is newline-delimited JSON (one capture per line) and append-only, so only its tail is read: a
 * long session log must not be loaded whole on every status request.
 */
function readHistory(file, limit = 20) {
  try {
    const size = fs.statSync(file).size;
    const from = Math.max(0, size - 256 * 1024);
    const fd = fs.openSync(file, "r");
    let text;
    try {
      const buf = Buffer.alloc(size - from);
      fs.readSync(fd, buf, 0, buf.length, from);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
    // A read that starts mid-line leaves an incomplete first entry; parsing drops it.
    return text
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        try {
          return JSON.parse(s);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .slice(-limit);
  } catch {
    return [];
  }
}

export class Clippy {
  constructor(options = {}) {
    this._exe = options.exe || CLIPPY_EXE;
    this._dir = options.dir || clippyDataDir();
    this._legacyDirsOverride = Array.isArray(options.legacyDirs) ? options.legacyDirs : null;
    this.enabled = options.enabled === true;
    this.onEnabledChange = options.onEnabledChange || null;
    this.running = false;
    this.onCopy = null; // ( { window, text, typed, at } ) => void
    this.onState = null; // ( { running, enabled, installed, dir } ) => void
    this._timer = null;
    this._lastCapture = null; // "mtime:size" of the last clippy_capture.json seen
    this._startedAt = 0; // a task takes a moment to spawn its process; do not un-set running yet
    this._prepared = false;
  }

  /** Create the canonical data folder and bring over files from an older manual/default location. */
  _prepareDir() {
    if (this._prepared) return;
    this._prepared = true;
    try {
      fs.mkdirSync(this._dir, { recursive: true });
    } catch {
      /* a shared read-only folder may already exist; the recorder reports a write failure */
    }
    try {
      const hasNew =
        fs.existsSync(path.join(this._dir, CAPTURE_NAME)) ||
        fs.existsSync(path.join(this._dir, HISTORY_NAME));
      if (!hasNew) {
        for (const legacy of this._legacyDirs()) {
          if (!legacy || sameDir(legacy, this._dir)) continue;
          const cap = path.join(legacy, CAPTURE_NAME);
          const hist = path.join(legacy, HISTORY_NAME);
          if (fs.existsSync(cap) || fs.existsSync(hist)) {
            if (fs.existsSync(cap))
              try {
                fs.copyFileSync(cap, path.join(this._dir, CAPTURE_NAME));
              } catch {}
            if (fs.existsSync(hist))
              try {
                fs.copyFileSync(hist, path.join(this._dir, HISTORY_NAME));
              } catch {}
            break;
          }
        }
      }
    } catch {
      /* migration is best effort; a read-only folder is reported by the recorder write */
    }
    try {
      fs.rmSync(path.join(path.dirname(this._exe), "clippy_dir.txt"), { force: true });
    } catch {
      /* legacy path file */
    }
  }

  _legacyDirs() {
    const out = [];
    try {
      const p = fs.readFileSync(path.join(path.dirname(this._exe), "clippy_dir.txt"), "utf8").trim();
      if (p && path.isAbsolute(p)) out.push(p);
    } catch {
      /* no legacy override */
    }
    if (this._legacyDirsOverride) {
      out.push(...this._legacyDirsOverride);
      return out;
    }
    // Earlier builds kept Clippy data per user, per console install, or in LocalAppData.
    out.push(path.join(profileRoot(), "clippy"));
    out.push(path.join(process.env.ProgramData || "C:\\ProgramData", "PocketDesk", "console", "clippy"));
    const local = process.env.LOCALAPPDATA;
    if (local) out.push(path.join(local, "PocketDesk", "clippy"));
    return out;
  }

  /** Deliver the current state to the browser/phone connections. */
  _emit() {
    if (this.onState)
      try {
        this.onState({
          running: this.running,
          enabled: this.enabled,
          installed: true,
          dir: this._dir,
        });
      } catch {
        /* silent */
      }
  }

  /** The directory clippy writes its capture/history files to. */
  getDir() {
    this._prepareDir();
    return this._dir;
  }

  /** Does the internal Clippy scheduled task point at the bundled exe and canonical folder? */
  _taskXml() {
    try {
      const raw = execFileSync("schtasks.exe", ["/Query", "/TN", TASK, "/XML"], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      let text = raw.toString("utf8");
      if (text.includes("\u0000")) text = raw.toString("utf16le");
      return text;
    } catch {
      return "";
    }
  }

  _taskExists() {
    return this._taskXml().includes("<Task ");
  }

  /**
   * Does the task use the shared data folder with an installed clippy.exe? The exe may belong to
   * another PocketDesk copy (normal, protected or SYSTEM console); the task is shared, so reuse it
   * rather than rewriting it on every endpoint's start.
   */
  _taskMatches(xml, dir) {
    const text = String(xml || "");
    if (!/<task[\s>]/i.test(text)) return false;
    const taskExe = stripQuotes(xmlUnescape(xmlTag(text, "Command"))).trim();
    if (!taskExe) return false;
    const taskDir = stripQuotes(xmlUnescape(taskDirFromArgs(xmlUnescape(xmlTag(text, "Arguments")))));
    if (!taskDir || normalizeTaskPath(taskDir) !== normalizeTaskPath(dir)) return false;
    return fs.existsSync(taskExe);
  }

  /** Is clippy.exe actually running? */
  _processRunning() {
    try {
      const out = execFileSync("tasklist.exe", ["/FI", "IMAGENAME eq clippy.exe", "/FO", "CSV", "/NH"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      return /"clippy\.exe"/i.test(out);
    } catch {
      return null;
    }
  }

  /** Register or refresh the internal task. Installers call this at install; the daemon repairs a stale task. */
  async ensureTask() {
    const dir = this.getDir();
    if (this._taskMatches(this._taskXml(), dir)) return { ok: true, already: true };
    if (!fs.existsSync(this._exe)) return { ok: false, error: `clippy.exe not found at ${this._exe}` };
    try {
      if (isElevated()) {
        execFileSync(this._exe, ["--install", "--quiet", "--dir", dir], {
          encoding: "utf8",
          windowsHide: true,
        });
      } else {
        const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
        const ps =
          "$ErrorActionPreference='Stop'; try { $p = Start-Process -FilePath " +
          q(this._exe) +
          " -ArgumentList '--install','--quiet','--dir'," +
          q('"' + dir + '"') +
          " -Verb runas -Wait -PassThru; exit $p.ExitCode } catch { exit 1 }";
        execFileSync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps],
          { encoding: "utf8", windowsHide: true },
        );
      }
    } catch (e) {
      return { ok: false, error: String(e.stderr || e.message || e).trim() };
    }
    if (!this._taskMatches(this._taskXml(), dir)) {
      return { ok: false, error: "the Clippy scheduled task was not created" };
    }
    return { ok: true };
  }

  /** Backward-compatible alias for older clients; the task is now part of PocketDesk. */
  async install() {
    return this.ensureTask();
  }

  /** Start the recorder, repairing the bundled task first when needed. */
  async start() {
    if (this.running) return { ok: true, already: true };
    if (!fs.existsSync(this._exe)) return { ok: false, error: `clippy.exe not found at ${this._exe}` };
    const ensured = await this.ensureTask();
    if (!ensured.ok) return ensured;
    if (this._processRunning() === true) {
      this.running = true;
      this._startWatch();
      this._emit();
      return { ok: true, already: true };
    }
    try {
      execFileSync("schtasks.exe", ["/Run", "/TN", TASK], { encoding: "utf8", windowsHide: true });
      this.running = true;
      this._startedAt = Date.now();
      let live = this._processRunning();
      for (let i = 0; i < 20 && live !== true; i++) {
        await new Promise((r) => setTimeout(r, 150));
        live = this._processRunning();
      }
      if (live === false) {
        this.running = false;
        this._startedAt = 0;
        this._emit();
        return { ok: false, error: "clippy did not start (is a user signed in?)" };
      }
      this._startWatch();
      this._emit();
      return { ok: true };
    } catch (e) {
      this.running = false;
      this._emit();
      return { ok: false, error: e.message };
    }
  }

  /** Stop the recorder and its watcher. */
  async stop() {
    this._stopWatch();
    try {
      execFileSync("schtasks.exe", ["/End", "/TN", TASK], { encoding: "utf8", windowsHide: true });
    } catch {
      /* already gone */
    }
    for (let i = 0; i < 20 && this._processRunning() === true; i++)
      await new Promise((r) => setTimeout(r, 100));
    if (this._processRunning() === true) {
      try {
        execFileSync("taskkill.exe", ["/IM", "clippy.exe", "/F"], { encoding: "utf8", windowsHide: true });
      } catch {
        /* already gone */
      }
    }
    this._startedAt = 0;
    this.running = false;
    this._emit();
    return { ok: true };
  }

  /** Dashboard toggle: persist the enabled state and start/stop the bundled recorder. */
  async setEnabled(on) {
    const want = Boolean(on);
    const was = this.enabled;
    if (want) {
      const r = await this.start();
      if (!r.ok) {
        this.enabled = false;
        if (was) this.onEnabledChange?.(false);
        this._emit();
        return r;
      }
      this.enabled = true;
      if (!was) this.onEnabledChange?.(true);
      this._emit();
      return { ...r, ok: true, enabled: true };
    }
    await this.stop();
    this.enabled = false;
    if (was) this.onEnabledChange?.(false);
    this._emit();
    return { ok: true, enabled: false };
  }

  /** Reconcile the persisted toggle when the daemon starts. */
  async syncOnStartup() {
    if (this.enabled) {
      const r = await this.start();
      if (!r.ok) {
        this.running = false;
        this._emit();
        return r;
      }
      return { ok: true, running: this.running, enabled: this.enabled };
    }
    if (this._processRunning() === true) await this.stop();
    else {
      this._stopWatch();
      this.running = false;
      this._emit();
    }
    return { ok: true, running: this.running, enabled: false };
  }

  /** Stop, remove the internal task and clear local state. */
  async remove() {
    if (this.running || this._processRunning() === true) await this.stop();
    try {
      execFileSync("schtasks.exe", ["/Delete", "/F", "/TN", TASK], { encoding: "utf8", windowsHide: true });
    } catch {
      /* already absent */
    }
    const was = this.enabled;
    this.enabled = false;
    this.running = false;
    if (was) this.onEnabledChange?.(false);
    this._emit();
    return { ok: true };
  }

  _captureStamp() {
    try {
      const capFile = path.join(this._dir, CAPTURE_NAME);
      if (!fs.existsSync(capFile)) return null;
      const st = fs.statSync(capFile);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return null;
    }
  }

  _startWatch() {
    this._stopWatch();
    // Existing captures from an earlier run are not new events.
    this._lastCapture = this._captureStamp();
    this._timer = setInterval(() => this._checkCapture(), 500);
  }

  _stopWatch() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  _checkCapture() {
    try {
      const capFile = path.join(this._dir, CAPTURE_NAME);
      if (!fs.existsSync(capFile)) return;
      const st = fs.statSync(capFile);
      // Size as well as mtime: two captures inside one filesystem timestamp tick still differ.
      const stamp = `${st.mtimeMs}:${st.size}`;
      if (stamp === this._lastCapture) return;
      const cap = readJson(capFile);
      if (!cap) return;
      this._lastCapture = stamp;
      if ((cap.text || cap.typed) && this.onCopy) {
        try {
          this.onCopy({
            window: cap.window || "",
            text: cap.text || "",
            typed: cap.typed || "",
            at: cap.at || "",
          });
        } catch {
          /* callback must not kill the watcher */
        }
      }
    } catch {
      /* directory may not exist yet; silent */
    }
  }

  /** Current state: running/enabled flags, fixed data dir, recent history, bundled exe path. */
  async status() {
    const live = this._processRunning();
    // Just-started clippy.exe may not be in the process table yet; let the flag stand for a moment.
    if (live !== null && Date.now() - this._startedAt > 5000 && live !== this.running) {
      this.running = live;
      if (live) this._startWatch();
      else {
        this._stopWatch();
        if (this.enabled) {
          this.enabled = false;
          this.onEnabledChange?.(false);
        }
      }
    }
    const dir = this.getDir();
    const history = readHistory(path.join(dir, HISTORY_NAME));
    this._emit();
    return {
      ok: true,
      running: this.running,
      enabled: this.enabled,
      installed: true,
      exe: this._exe,
      dir,
      history,
    };
  }

  /** The most recent Ctrl+C capture, or the history entry with [at] when given. */
  async latest(at) {
    if (at) {
      const hit = readHistory(path.join(this._dir, HISTORY_NAME), 200)
        .reverse()
        .find((e) => e.at === at);
      if (hit)
        return {
          ok: true,
          window: hit.window || "",
          text: hit.text || "",
          typed: hit.typed || "",
          at: hit.at || "",
        };
    }
    const cap = readJson(path.join(this._dir, CAPTURE_NAME));
    if (!cap || (!cap.text && !cap.typed)) return { ok: false, error: "no clippy capture yet" };
    return {
      ok: true,
      window: cap.window || "",
      text: cap.text || "",
      typed: cap.typed || "",
      at: cap.at || "",
    };
  }

  /** Daemon shutdown: stop watching and stop the recorder; the persisted toggle restarts it next boot. */
  dispose() {
    this._stopWatch();
    if (this.running) {
      try {
        execFileSync("schtasks.exe", ["/End", "/TN", TASK], { windowsHide: true, stdio: "ignore" });
      } catch {
        /* already gone */
      }
      try {
        execFileSync("taskkill.exe", ["/IM", "clippy.exe", "/F"], { windowsHide: true, stdio: "ignore" });
      } catch {
        /* already gone */
      }
    }
    this.running = false;
  }
}
