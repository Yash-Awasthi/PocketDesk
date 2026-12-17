import test from "node:test";
import assert from "node:assert/strict";
import { FrameReader } from "../src/iroh_link.js";

const frame = (s) => {
  const body = Buffer.isBuffer(s) ? s : Buffer.from(s);
  const b = Buffer.alloc(4 + body.length);
  b.writeUInt32BE(body.length, 0);
  body.copy(b, 4);
  return b;
};

/** A recv stream shaped like the binding's: read/readExact return number arrays, read returns [] at the end. */
function fakeRecv(bytes, chunks) {
  let pos = 0;
  let i = 0;
  const calls = { read: 0, readExact: 0 };
  return {
    calls,
    async read(limit) {
      calls.read++;
      const n = Math.min(limit, chunks[i++ % chunks.length], bytes.length - pos);
      const out = [...bytes.subarray(pos, pos + n)];
      pos += n;
      return out;
    },
    async readExact(n) {
      calls.readExact++;
      if (bytes.length - pos < n) throw new Error("early eof");
      const out = [...bytes.subarray(pos, pos + n)];
      pos += n;
      return out;
    },
  };
}

test("frames split across reads and several frames in one read come out whole", async () => {
  const data = Buffer.concat([frame("a"), frame("hello"), frame(""), frame("xyz")]);
  for (const chunks of [[1], [3], [5, 2], [1000]]) {
    const r = new FrameReader(fakeRecv(data, chunks), 1 << 20, 16);
    const got = [];
    for (let m; (m = await r.readFrame());) got.push(m.toString());
    assert.deepEqual(got, ["a", "hello", "", "xyz"], `chunks ${chunks}`);
  }
});

test("readBytes keeps what follows buffered for the next frame", async () => {
  const data = Buffer.concat([Buffer.from([0, 0, 0, 7]), frame("gop")]);
  const r = new FrameReader(fakeRecv(data, [1000]), 1 << 20);
  assert.equal((await r.readBytes(4)).readUInt32BE(0), 7);
  assert.equal((await r.readFrame()).toString(), "gop");
  assert.equal(await r.readFrame(), null);
});

test("a frame larger than the buffer reads its tail in one call", async () => {
  const big = Buffer.alloc(100, 9);
  const recv = fakeRecv(Buffer.concat([frame(big), frame("after")]), [4]);
  const r = new FrameReader(recv, 1 << 20, 16);
  assert.deepEqual(await r.readFrame(), big);
  assert.equal(recv.calls.readExact, 1);
  assert.equal((await r.readFrame()).toString(), "after");
});

test("the stream ending mid-frame throws and a clean end returns null", async () => {
  const cut = frame("hello").subarray(0, 6);
  await assert.rejects(new FrameReader(fakeRecv(cut, [2]), 1 << 20).readFrame(), /mid-frame/);
  await assert.rejects(new FrameReader(fakeRecv(Buffer.from([0, 0]), [2]), 1 << 20).readFrame(), /mid-frame/);
  assert.equal(await new FrameReader(fakeRecv(Buffer.alloc(0), [4]), 1 << 20).readFrame(), null);
});

test("an oversized length is refused before its body is read", async () => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(1000, 0);
  const recv = fakeRecv(head, [4]);
  await assert.rejects(new FrameReader(recv, 999).readFrame(), (e) => e.tooBig === true);
  assert.equal(recv.calls.readExact, 0);
});
