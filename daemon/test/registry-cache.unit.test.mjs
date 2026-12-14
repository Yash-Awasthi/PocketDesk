// The registry's warm start: a restart answers from the last scan's results at once, and only
// when nothing they depend on (probe command, GUI path, manifest folder, PATH) has changed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "rh-regcache-"));
const manifests = path.join(root, "manifests");
fs.mkdirSync(manifests);
const present = path.join(root, "Present.exe");
fs.writeFileSync(present, "");
const write = (name, obj) => fs.writeFileSync(path.join(manifests, name), JSON.stringify(obj));
write("present.json", {
  id: "present",
  name: "Present",
  adapter: "gui",
  paths: { [process.platform]: present },
});
write("absent.json", {
  id: "absent",
  name: "Absent",
  adapter: "gui",
  paths: { [process.platform]: path.join(root, "Absent.exe") },
});

// The registry reads both when its module is evaluated.
process.env.RH_MANIFESTS = manifests;
process.env.RH_HOME = path.join(root, "home");
const reg = await import("../src/registry.js");

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test("a full scan writes the cache", async () => {
  await reg.scanAll(() => {});
  const c = JSON.parse(fs.readFileSync(reg.cacheFile(), "utf8"));
  assert.equal(c.v, 1);
  assert.equal(c.items.present.installed, true);
  assert.equal(c.items.absent.installed, false);
  assert.ok(!JSON.stringify(c).includes(process.env.PATH || "\u0000"), "PATH is stored hashed, not in clear");
});

test("an unchanged setup seeds every tool from the cache", () => {
  reg.loadManifests();
  assert.equal(reg.seedFromCache(), true);
  const byId = Object.fromEntries(reg.list().map((r) => [r.manifest.id, r]));
  assert.equal(byId.present.installed, true);
  assert.equal(byId.absent.installed, false);
});

test("a manifest with no cached answer means a full scan", () => {
  write("new.json", { id: "new", name: "New", adapter: "gui", paths: { [process.platform]: present } });
  reg.loadManifests();
  assert.equal(reg.seedFromCache(), false);
  fs.rmSync(path.join(manifests, "new.json"));
});

test("a changed probe (here a GUI path) means a full scan", () => {
  write("present.json", {
    id: "present",
    name: "Present",
    adapter: "gui",
    paths: { [process.platform]: path.join(root, "Moved.exe") },
  });
  reg.loadManifests();
  assert.equal(reg.seedFromCache(), false);
});

test("a different PATH means a full scan", async () => {
  write("present.json", {
    id: "present",
    name: "Present",
    adapter: "gui",
    paths: { [process.platform]: present },
  });
  await reg.scanAll(() => {});
  const saved = process.env.PATH;
  process.env.PATH = `${saved}${path.delimiter}${root}`;
  try {
    reg.loadManifests();
    assert.equal(reg.seedFromCache(), false);
  } finally {
    process.env.PATH = saved;
  }
});

test("a corrupt cache file is ignored", () => {
  fs.writeFileSync(reg.cacheFile(), "{not json");
  reg.loadManifests();
  assert.equal(reg.seedFromCache(), false);
});

test("scan() answers from the cache and still finishes the full scan behind it", async () => {
  await reg.scanAll(() => {});
  reg.loadManifests();
  const seen = [];
  await reg.scan((m) => seen.push(m));
  assert.equal(seen.length, 1, "the warm answer is broadcast at once");
  await reg.ready;
  // The background scan broadcasts again when it lands.
  for (let i = 0; i < 100 && seen.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(seen.length, 2);
});
