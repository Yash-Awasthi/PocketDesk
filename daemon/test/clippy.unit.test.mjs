import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Clippy } from "../src/clippy.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pd-clippy-"));
const exe = path.join(tmp, "clippy.exe");
const dirConfig = path.join(tmp, "clippy_dir.txt");
fs.writeFileSync(exe, "");

const make = (dir, options = {}) => new Clippy({ exe, dir: dir || path.join(tmp, "canonical"), ...options });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

after(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {}
});

describe("Clippy bridge", () => {
  it("ships the Windows recorder executable with the daemon", () => {
    const shipped = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "clippy", "clippy.exe");
    assert.ok(fs.statSync(shipped).size > 10_000);
  });

  it("uses the fixed PocketDesk folder and migrates an old capture there", () => {
    const data = path.join(tmp, "canonical");
    const legacy = path.join(tmp, "legacy");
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

  it("does not replay an old capture when watching starts, but reports a new one", async () => {
    const data = path.join(tmp, "watch");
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
    const data = path.join(tmp, "history");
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

  it("matches a scheduled task only for the current exe and data folder", () => {
    const cli = make(path.join(tmp, "task-data"));
    const dir = path.join(tmp, "task-data");
    const xml = `<Task version="1.2"><Actions><Exec><Command>"${exe}"</Command><Arguments>--dir "${dir}"</Arguments></Exec></Actions></Task>`;
    assert.equal(cli._taskMatches(xml, dir), true);
    assert.equal(cli._taskMatches(xml, path.join(tmp, "elsewhere")), false);
    const oldExe = xml.replace(exe, path.join(tmp, "old-clippy.exe"));
    assert.equal(cli._taskMatches(oldExe, dir), false);
  });

  it("persists the toggle only when enabling or disabling succeeds", async () => {
    const saved = [];
    const cli = make(path.join(tmp, "toggle"), {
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
    const on = make(path.join(tmp, "start-on"), { enabled: true });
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
    const off = make(path.join(tmp, "start-off"), { enabled: false });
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
