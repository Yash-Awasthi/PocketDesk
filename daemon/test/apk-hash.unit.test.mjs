// The reproducible-build fingerprint has to be stable and has to refuse things that
// are not zips, otherwise the release check in docs/REPRODUCIBLE-BUILD.md is noise.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { REPO, check, makeTmp, finish } from "./helpers.mjs";

const script = path.join(REPO, "app", "scripts", "apk-content-hash.mjs");
check("apk-content-hash.mjs exists", fs.existsSync(script));

function run(args) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [script, ...args], { encoding: "utf8" }).trim() };
  } catch (e) {
    return { code: e.status ?? -1, out: `${e.stdout || ""}${e.stderr || ""}`.trim() };
  }
}

const tmp = makeTmp("apk-hash");
const notZip = path.join(tmp, "not-an-apk.apk");
fs.writeFileSync(notZip, "this is not a zip file\n");
const bad = run([notZip]);
check("a non-zip is rejected with a reason", bad.code === 1 && /not a zip/.test(bad.out));

const empty = run([]);
check("a missing argument prints usage", empty.code === 2 && /usage:/.test(empty.out));

// A real zip, built twice with the same contents, must fingerprint the same.
const srcDir = path.join(tmp, "src");
fs.mkdirSync(srcDir, { recursive: true });
fs.writeFileSync(path.join(srcDir, "a.txt"), "alpha\n");
fs.writeFileSync(path.join(srcDir, "b.txt"), "beta\n");

/** A stored-entry zip, so the fingerprint checks run on every OS (no PowerShell, no zip tool). */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function makeZip(file, entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  const time = 0;
  const date = (1 << 5) | 1; // 1980-01-01, the earliest DOS date
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const body = Buffer.from(data);
    const crc = crc32(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, nameBuf, body);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(body.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cd, nameBuf]));
    offset += local.length + nameBuf.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...parts, cdBuf, eocd]));
}

const entries = () => [
  { name: "a.txt", data: fs.readFileSync(path.join(srcDir, "a.txt")) },
  { name: "b.txt", data: fs.readFileSync(path.join(srcDir, "b.txt")) },
];

const zips = [];
for (const n of [1, 2]) {
  const z = path.join(tmp, `pack${n}.zip`);
  makeZip(z, entries());
  zips.push(z);
}

const h1 = run([zips[0]]);
const h2 = run([zips[1]]);
check("a real zip fingerprints cleanly", h1.code === 0 && /^[0-9a-f]{64}\s+\d+ entries/.test(h1.out), h1.out);
check(
  "two zips with the same content fingerprint the same",
  h1.out.split(/\s+/)[0] === h2.out.split(/\s+/)[0],
  `${h1.out} | ${h2.out}`,
);
check("the entry count is reported, not implied", /2 entries/.test(h1.out), h1.out);

// Changing one byte of content must change the fingerprint.
fs.writeFileSync(path.join(srcDir, "a.txt"), "alpha!\n");
const changed = path.join(tmp, "pack3.zip");
makeZip(changed, entries());
const h3 = run([changed]);
check(
  "a content change moves the fingerprint",
  h3.out.split(/\s+/)[0] !== h1.out.split(/\s+/)[0],
  `${h1.out} | ${h3.out}`,
);

finish();
