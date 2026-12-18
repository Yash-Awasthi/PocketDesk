import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Clippy, clippyDataDir } from "../src/clippy.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pd-clippy-"));
const exe = path.join(tmp, "clippy.exe");
const dirConfig = path.join(tmp, "clippy_dir.txt");
const savedEnv = {
  ProgramData: process.env.ProgramData,
  LOCALAPPDATA: process.env.LOCALAPPDATA,
  RH_HOME: process.env.RH_HOME,
};
// Keep every default/legacy path inside the test temp folder, never the machine's real folders.
process.env.ProgramData = path.join(tmp, "ProgramData");
process.env.LOCALAPPDATA = path.join(tmp, "LocalAppData");
process.env.RH_HOME = path.join(tmp, "profile");
fs.writeFileSync(exe, "");

const shared = (name) => path.join(tmp, name);
const make = (dir, options = {}) => new Clippy({ exe, dir: dir || shared("canonical"), ...options });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanLegacy = () => {
  fs.rmSync(path.join(process.env.RH_HOME, "clippy"), { recursive: true, force: true });
  fs.rmSync(path.join(process.env.ProgramData, "PocketDesk"), { recursive: true, force: true });
  fs.rmSync(path.join(process.env.LOCALAPPDATA, "PocketDesk"), { recursive: true, force: true });
};

after(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {}
});

describe("Clippy bridge", () => {
  it("ships the Windows recorder executable with the daemon", () => {
    const shipped = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "clippy", "clippy.exe");
    assert.ok(fs.statSync(shipped).size > 10_000);
  });

  it("uses one shared Clippy data folder across Windows installs", () => {
    const expected =
      process.platform === "win32"
        ? path.join(process.env.ProgramData, "PocketDesk", "clippy")
        : path.join(process.env.RH_HOME, "clippy");
    assert.equal(clippyDataDir(), expected);
    assert.equal(new Clippy({ exe }).getDir(), expected);
  });

  it("uses the fixed PocketDesk folder and migrates an old capture there", () => {
    cleanLegacy();
    const data = shared("canonical");
    const legacy = shared("legacy");
    fs.mkdirSync(legacy, { recursive: true });
    const oldCap = JSON.stringify({ at: "old", window: "game", text: "working", typed: "" });
    fs.writeFileSync(path.join(legacy, "clippy_capture.json"), oldCap);
    fs.writeFileSync(path.join(legacy, "clippy_history.json"), oldCap + "\n");
    fs.writeFileSync(dirConfig, legacy + "\n");
    const cli = make(data);
    assert.equal(cli.getDir(), data);
    assert.equal(fs.readFileSync(path.join(data, "clippy_capture.json"), "utf8"), oldCap);
    assert.equal(fs.readFileSync(path.join(data, "clippy_history.json"), "utf8"), oldCap + "\n");
    assert.equal(fs.existsSync(dirConfig), false);
  });

  it("migrates capture and history from old profile, console and LocalAppData folders", () => {
    const roots = [
      ["profile", path.join(process.env.RH_HOME, "clippy")],
      ["console", path.join(process.env.ProgramData, "PocketDesk", "console", "clippy")],
      ["local", path.join(process.env.LOCALAPPDATA, "PocketDesk", "clippy")],
    ];
    try {
      for (const [name, legacy] of roots) {
        cleanLegacy();
        fs.rmSync(dirConfig, { force: true });
        fs.mkdirSync(legacy, { recursive: true });
        const cap = JSON.stringify({ at: name, window: name, text: "old", typed: "" });
        fs.writeFileSync(path.join(legacy, "clippy_capture.json"), cap);
        fs.writeFileSync(path.join(legacy, "clippy_history.json"), cap + "\n");
        const data = shared(`migrated-${name}`);
        const cli = make(data);
        assert.equal(cli.getDir(), data);
        assert.equal(fs.readFileSync(path.join(data, "clippy_capture.json"), "utf8"), cap);
        assert.equal(fs.readFileSync(path.join(data, "clippy_history.json"), "utf8"), cap + "\n");
      }
    } finally {
      cleanLegacy();
    }
  });

  it("keeps existing shared captures instead of overwriting from a legacy folder", () => {
    const legacy = shared("legacy-existing");
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(
      path.join(legacy, "clippy_capture.json"),
      JSON.stringify({ at: "old", window: "old", text: "old", typed: "" }),
    );
    const data = shared("existing");
    fs.mkdirSync(data, { recursive: true });
    const current = JSON.stringify({ at: "new", window: "new", text: "new", typed: "" });
    fs.writeFileSync(path.join(data, "clippy_capture.json"), current);
    const cli = make(data, { legacyDirs: [legacy] });
    assert.equal(cli.getDir(), data);
    assert.equal(fs.readFileSync(path.join(data, "clippy_capture.json"), "utf8"), current);
  });

  it("does not fail when the shared folder cannot be created or written", () => {
    const blocker = shared("file-blocker");
    fs.writeFileSync(blocker, "");
    const dir = path.join(blocker, "clippy");
    const legacy = shared("legacy-readonly");
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, "clippy_capture.json"), "{}");
    const cli = make(dir, { legacyDirs: [legacy] });
    assert.equal(cli.getDir(), dir);
  });

  it("does not replay an old capture when watching starts, but reports a new one", async () => {
    const data = shared("watch");
    const cli = make(data);
    const cap = path.join(data, "clippy_capture.json");
    cli.getDir();
    fs.writeFileSync(cap, JSON.stringify({ at: "old", window: "game", text: "old text", typed: "" }));
    const copies = [];
    cli.onCopy = (c) => copies.push(c);
    cli._startWatch();
    await sleep(650);
    assert.equal(copies.length, 0);
    fs.writeFileSync(
      cap,
      JSON.stringify({ at: "new", window: "game", text: "a newer and longer capture", typed: "" }),
    );
    for (let i = 0; i < 20 && !copies.length; i++) await sleep(100);
    assert.equal(copies.length, 1);
    assert.equal(copies[0].at, "new");
    assert.equal(copies[0].window, "game");
    cli._stopWatch();
  });

  it("returns the latest capture or a history entry by timestamp", async () => {
    const data = shared("history");
    const cli = make(data);
    cli.getDir();
    const a = { at: "t1", window: "w1", text: "first", typed: "" };
    const b = { at: "t2", window: "w2", text: "", typed: "typed second" };
    fs.writeFileSync(
      path.join(data, "clippy_history.json"),
      JSON.stringify(a) + "\n" + JSON.stringify(b) + "\n",
    );
    fs.writeFileSync(path.join(data, "clippy_capture.json"), JSON.stringify(b));
    assert.deepEqual(await cli.latest(), {
      ok: true,
      window: "w2",
      text: "",
      typed: "typed second",
      at: "t2",
    });
    assert.deepEqual(await cli.latest("t1"), { ok: true, window: "w1", text: "first", typed: "", at: "t1" });
  });

  it("reuses a Clippy task owned by another installed copy for the shared folder", async () => {
    const dir = shared("task-data");
    const otherExe = path.join(shared("protected-copy"), "clippy.exe");
    fs.mkdirSync(path.dirname(otherExe), { recursive: true });
    fs.writeFileSync(otherExe, "");
    const xml = `<Task version="1.2"><Actions><Exec><Command>"${otherExe}"</Command><Arguments>--dir "${dir}"</Arguments></Exec></Actions></Task>`;
    const cli = make(dir);
    assert.equal(cli._taskMatches(xml, dir), true);
    assert.equal(cli._taskMatches(xml, shared("elsewhere")), false);
    cli._taskXml = () => xml;
    assert.deepEqual(await cli.ensureTask(), { ok: true, already: true });
  });

  it("rewrites a Clippy task when its exe is gone or its data folder differs", () => {
    const dir = shared("task-rewrite");
    const cli = make(dir);
    const missingExe = path.join(shared("removed-copy"), "clippy.exe");
    const missing = `<Task version="1.2"><Actions><Exec><Command>"${missingExe}"</Command><Arguments>--dir "${dir}"</Arguments></Exec></Actions></Task>`;
    assert.equal(cli._taskMatches(missing, dir), false);
    const wrongDir = `<Task version="1.2"><Actions><Exec><Command>"${exe}"</Command><Arguments>--dir "${shared("old-data")}"</Arguments></Exec></Actions></Task>`;
    assert.equal(cli._taskMatches(wrongDir, dir), false);
    assert.equal(cli._taskMatches("", dir), false);
  });

  it("parses real schtasks XML quoting and entity-escaped task arguments", () => {
    const dir = shared("task-quoted");
    const cli = make(dir);
    const quoted = `<Task version="1.2"><Actions><Exec><Command>"${exe}"</Command><Arguments>--dir "${dir}"</Arguments></Exec></Actions></Task>`;
    assert.equal(cli._taskMatches(quoted, dir), true);
    const escaped = `<Task version="1.2"><Actions><Exec><Command>&quot;${exe}&quot;</Command><Arguments>--dir &quot;${dir}&quot;</Arguments></Exec></Actions></Task>`;
    assert.equal(cli._taskMatches(escaped, dir), true);
    const forward = `<Task version="1.2"><Actions><Exec><Command>${exe}</Command><Arguments>--dir ${dir.replace(/\\/g, "/")}</Arguments></Exec></Actions></Task>`;
    assert.equal(cli._taskMatches(forward, dir), true);
  });

  it("persists the toggle only when enabling or disabling succeeds", async () => {
    const saved = [];
    const cli = make(shared("toggle"), {
      enabled: false,
      onEnabledChange: (v) => saved.push(v),
    });
    let starts = 0;
    let stops = 0;
    cli.start = async () => {
      starts++;
      cli.running = true;
      return { ok: true };
    };
    cli.stop = async () => {
      stops++;
      cli.running = false;
      return { ok: true };
    };
    assert.equal((await cli.setEnabled(true)).ok, true);
    assert.equal(cli.enabled, true);
    assert.equal(cli.running, true);
    assert.deepEqual(saved, [true]);
    assert.equal((await cli.setEnabled(true)).ok, true);
    assert.equal(starts, 2);
    assert.deepEqual(saved, [true]);
    assert.equal((await cli.setEnabled(false)).ok, true);
    assert.equal(cli.enabled, false);
    assert.equal(cli.running, false);
    assert.equal(stops, 1);
    assert.deepEqual(saved, [true, false]);
    cli.start = async () => ({ ok: false, error: "no session" });
    const failed = await cli.setEnabled(true);
    assert.equal(failed.ok, false);
    assert.equal(cli.enabled, false);
    assert.deepEqual(saved, [true, false]);
  });

  it("reconciles the persisted toggle on startup", async () => {
    let started = 0;
    const on = make(shared("start-on"), { enabled: true });
    on.start = async () => {
      started++;
      on.running = true;
      return { ok: true };
    };
    const r1 = await on.syncOnStartup();
    assert.equal(r1.ok, true);
    assert.equal(started, 1);
    assert.equal(on.running, true);

    let stopped = 0;
    const off = make(shared("start-off"), { enabled: false });
    off._processRunning = () => true;
    off.stop = async () => {
      stopped++;
      off.running = false;
      return { ok: true };
    };
    const r2 = await off.syncOnStartup();
    assert.equal(r2.ok, true);
    assert.equal(stopped, 1);
    assert.equal(off.running, false);
  });
});
