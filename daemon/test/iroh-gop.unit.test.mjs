import test from "node:test";
import assert from "node:assert/strict";
import { IrohSocket } from "../src/iroh_link.js";

function mockSocket() {
  const streams = [];
  const conn = {
    async openUni() {
      const s = {
        writes: [],
        finishCalls: 0,
        resetCalls: 0,
        async writeAll(arr) {
          this.writes.push(Buffer.from(arr));
        },
        async finish() {
          this.finishCalls++;
        },
        async reset() {
          this.resetCalls++;
        },
        async setPriority() {},
        async stop() {},
      };
      streams.push(s);
      return s;
    },
    acceptUni: () => new Promise(() => {}),
    closed: () => new Promise(() => {}),
    close() {},
  };
  const bi = {
    send: { setPriority: async () => {}, writeAll: async () => {} },
    recv: { read: () => new Promise(() => {}), readExact: () => new Promise(() => {}) },
  };
  return { sock: new IrohSocket(conn, bi), streams };
}

const tick = () => new Promise((r) => setTimeout(r, 20));

test("back-to-back keyframes close the superseded pending stream", async () => {
  const { sock, streams } = mockSocket();
  sock.sendVideo(0, Buffer.from([9]));
  sock.sendVideo(1, Buffer.from([1]));
  sock.sendVideo(1, Buffer.from([2]));
  await tick();
  assert.equal(streams.length, 2);
  assert.ok(streams[0].finishCalls || streams[0].resetCalls, "first GOP stream must be closed");
  assert.ok(!streams[1].finishCalls && !streams[1].resetCalls, "second GOP stream stays open");
  sock.sendVideo(2, Buffer.from([7]));
  await tick();
  assert.ok(
    streams[1].writes.some((b) => b.includes(Buffer.from([7]))),
    "later deltas go to the second stream",
  );
  assert.ok(
    !streams[0].writes.some((b) => b.includes(Buffer.from([7]))),
    "the superseded stream gets no deltas",
  );
  sock.close();
});
