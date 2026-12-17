/** clippy bridge — PocketDesk side of the clippy keystroke recorder. */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CLIPPY_EXE = path.join(
  path.dirname(path.dirname(fileURLToPath(import.meta.url))),
  "clippy",
  "clippy.exe",
);
const CLIPPY_DIR = path.dirname(CLIPPY_EXE);
const TASK = "Clippy";
const DIR_CONFIG_FILE = path.join(CLIPPY_DIR, "clippy_dir.txt");
const CAPTURE_NAME = "clippy_capture.json";
const HISTORY_NAME = "clippy_history.json";
// An install under Program Files cannot write beside the exe. A SYSTEM daemon keeps shared data
// under ProgramData so the elevated user-session recorder and the daemon can both reach it.
const LOCAL_APP_DATA = process.env.LOCALAPPDATA || "";
const FALLBACK_DIR =
  process.platform !== "win32"
    ? path.join(
        process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"),
        "PocketDesk",
        "clippy",
      )
    : !LOCAL_APP_DATA || /systemprofile/i.test(LOCAL_APP_DATA)
      ? path.join(process.env.ProgramData || "C:\\ProgramData", "PocketDesk", "clippy")
      : path.join(LOCAL_APP_DATA, "PocketDesk", "clippy");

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

const xmlEscape = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").toLowerCase();

function writable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, ".clippy_write_test");
    fs.writeFileSync(probe, "ok");
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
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
    this._dirConfig = options.dirConfig || DIR_CONFIG_FILE;
    this._fallbackDir = options.fallbackDir || FALLBACK_DIR;
    this._cachedDir = null;
    this.running = false;
    this.installed = false;
    this.onCopy = null; // ( { window, text, at } ) => void
    this.onState = null; // ( { running, installed } ) => void
    this._timer = null;
    this._lastCapture = null; // "mtime:size" of the last clippy_capture.json seen
    this._startedAt = 0; // a task takes a moment to spawn its process; do not un-set running yet
  }

  /**
   * Where clippy stores its data: the path in clippy_dir.txt beside the exe when it is set and usable,
   * otherwise one folder per user, then the exe's own folder, then that per-user folder whatever happens.
   */
  _dataDir() {
    if (this._cachedDir) return this._cachedDir;
    try {
      const p = fs.readFileSync(this._dirConfig, "utf8").trim();
      if (p && path.isAbsolute(p) && writable(p)) return (this._cachedDir = p);
    } catch {
      /* no override set */
    }
    try {
      fs.mkdirSync(this._fallbackDir, { recursive: true });
    } catch {
      /* reported on write */
    }
    if (writable(this._fallbackDir)) return (this._cachedDir = this._fallbackDir);
    const beside = path.dirname(this._exe);
    if (writable(beside)) return (this._cachedDir = beside);
    return (this._cachedDir = this._fallbackDir);
  }

  /** Tell every listener (server broadcasts it as clippy_state) about state changes. */
  _emit() {
    if (this.onState)
      try {
        this.onState({ running: this.running, installed: this.installed, dir: this._dataDir() });
      } catch {
        /* silent */
      }
  }

  /** The directory clippy writes its capture/history files to. */
  getDir() {
    return this._dataDir();
  }

  /** Point clippy at a new data directory (persisted in clippy_dir.txt beside the exe). */
  async setDir(dir) {
    const raw = String(dir ?? "").trim();
    if (raw && !path.isAbsolute(raw))
      return { ok: false, error: "path must be absolute (e.g. D:\\clippy-data)" };
    if (raw && !writable(raw)) return { ok: false, error: `cannot write to ${raw}` };
    try {
      if (raw) fs.writeFileSync(this._dirConfig, raw + "\n");
      else {
        try {
          fs.unlinkSync(this._dirConfig);
        } catch {
          /* already absent */
        }
      }
    } catch (e) {
      // A read-only install cannot persist the choice; the task still starts with --dir.
      if (!raw) return { ok: false, error: e.message };
    }
    this._cachedDir = raw || null;
    this._lastCapture = this._timer ? this._captureStamp() : null;
    this._emit();
    return { ok: true, dir: this._dataDir() };
  }

  /** Is the Clippy scheduled task registered? */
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

  _taskMatches(xml, dir) {
    const x = xml.toLowerCase();
    return x.includes("<task ") && x.includes(xmlEscape(this._exe)) && x.includes(xmlEscape(dir));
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

  /** Install clippy as a HighestAvailable scheduled task (elevated: UAC prompt once). */
  async install() {
    const dir = this._dataDir();
    if (this._taskMatches(this._taskXml(), dir)) {
      this.installed = true;
      this._emit();
      return { ok: true, already: true };
    }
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
          {
            encoding: "utf8",
            windowsHide: true,
          },
        );
      }
    } catch (e) {
      return { ok: false, error: String(e.stderr || e.message || e).trim() };
    }
    if (!this._taskMatches(this._taskXml(), dir)) {
      this.installed = false;
      this._emit();
      return { ok: false, error: "the Clippy scheduled task was not created" };
    }
    this.installed = true;
    this._emit();
    return { ok: true };
  }

  /** Start clippy through its elevated scheduled task. Installs (or refreshes) it first if needed. */
  async start() {
    if (this.running) return { ok: true, already: true };
    if (!fs.existsSync(this._exe)) return { ok: false, error: `clippy.exe not found at ${this._exe}` };
    // A task started before this daemon run is already recording; /Run would fail on it.
    if (this._processRunning()) {
      this.running = true;
      this._startWatch();
      this._emit();
      return { ok: true, already: true };
    }
    const inst = await this.install();
    if (!inst.ok) return inst;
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

  /** Stop clippy and the watcher. */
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

  _captureStamp() {
    try {
      const capFile = path.join(this._dataDir(), CAPTURE_NAME);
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
      const capFile = path.join(this._dataDir(), CAPTURE_NAME);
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

  /** Current state: running flag, installed flag, data dir, recent history, exe path. */
  async status() {
    this.installed = this._taskExists();
    const live = this._processRunning();
    // Just-started clippy.exe may not be in the process table yet; let the flag stand for a moment.
    if (live !== null && Date.now() - this._startedAt > 5000 && live !== this.running) {
      this.running = live;
      if (live) this._startWatch();
      else this._stopWatch();
    }
    const dir = this._dataDir();
    const history = readHistory(path.join(dir, HISTORY_NAME));
    this._emit();
    return { ok: true, running: this.running, installed: this.installed, exe: this._exe, dir, history };
  }

  /** The most recent Ctrl+C capture, or the history entry with [at] when given. */
  async latest(at) {
    if (at) {
      const hit = readHistory(path.join(this._dataDir(), HISTORY_NAME), 200)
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
    const cap = readJson(path.join(this._dataDir(), CAPTURE_NAME));
    if (!cap || (!cap.text && !cap.typed)) return { ok: false, error: "no clippy capture yet" };
    return {
      ok: true,
      window: cap.window || "",
      text: cap.text || "",
      typed: cap.typed || "",
      at: cap.at || "",
    };
  }

  /** Daemon shutdown: stop watching, but leave the recorder alone. */
  dispose() {
    this._stopWatch();
    this.running = false;
  }
}
