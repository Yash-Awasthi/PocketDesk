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
const fallback = path.join(tmp, "fallback");
fs.writeFileSync(exe, "");

const make = () => new Clippy({ exe, dirConfig, fallbackDir: fallback });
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

  it("selects and persists the configured data directory", async () => {
    const cli = make();
    assert.equal(cli.getDir(), fallback);
    assert.equal((await cli.setDir("relative/path")).ok, false);
    const data = path.join(tmp, "data");
    const res = await cli.setDir(data);
    assert.equal(res.ok, true);
    assert.equal(res.dir, data);
    assert.equal(cli.getDir(), data);
    assert.equal(fs.readFileSync(dirConfig, "utf8").trim(), data);
    const again = make();
    assert.equal(again.getDir(), data);
  });

  it("does not replay an old capture when watching starts, but reports a new one", async () => {
    const cli = make();
    const data = path.join(tmp, "watch");
    await cli.setDir(data);
    const cap = path.join(data, "clippy_capture.json");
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
    const cli = make();
    const data = path.join(tmp, "history");
    await cli.setDir(data);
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
    const cli = make();
    const dir = path.join(tmp, "task-data");
    const xml = `<Task version="1.2"><Actions><Exec><Command>"${exe}"</Command><Arguments>--dir "${dir}"</Arguments></Exec></Actions></Task>`;
    assert.equal(cli._taskMatches(xml, dir), true);
    assert.equal(cli._taskMatches(xml, path.join(tmp, "elsewhere")), false);
    const oldExe = xml.replace(exe, path.join(tmp, "old-clippy.exe"));
    assert.equal(cli._taskMatches(oldExe, dir), false);
  });
});
