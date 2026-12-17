// PC-sound plumbing that runs on every OS, without a sound card.
import test from "node:test";
import assert from "node:assert/strict";
import { AdtsReader, rawInput, pulseMonitorSource } from "../src/desktop_audio.js";
import remoteHandlers from "../src/handlers/remote.js";

test("the pulse capture source is the default sink's monitor, falling back to the default monitor", () => {
  assert.equal(
    pulseMonitorSource(() => "alsa_output.pci-0000_00_1f.3.analog-stereo\n"),
    "alsa_output.pci-0000_00_1f.3.analog-stereo.monitor",
  );
  assert.equal(
    pulseMonitorSource(() => {
      throw new Error("pactl missing");
    }),
    "@DEFAULT_MONITOR@",
  );
});

function adts(payload) {
  const len = payload.length + 7;
  return Buffer.from([
    0xff,
    0xf1,
    0x4c,
    0x80 | ((len >> 11) & 3),
    (len >> 3) & 0xff,
    ((len & 7) << 5) | 0x1f,
    0xfc,
    ...payload,
  ]);
}

test("ADTS frames come out whole however the bytes are split", () => {
  const a = adts(Buffer.from([1, 2, 3])),
    b = adts(Buffer.from([4, 5]));
  const r = new AdtsReader();
  const out = [];
  for (const byte of Buffer.concat([a, b])) out.push(...r.push(Buffer.from([byte])));
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], a);
  assert.deepEqual(out[1], b);
});

test("a reader resynchronises after junk to the next frame", () => {
  const good = adts(Buffer.from([9, 9]));
  const r = new AdtsReader();
  const out = r.push(Buffer.concat([Buffer.from([0x12, 0x34]), good]));
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], good);
});

test("a half frame waits for the rest instead of being emitted", () => {
  const f = adts(Buffer.from([1, 2, 3, 4]));
  const r = new AdtsReader();
  assert.equal(r.push(f.subarray(0, 5)).length, 0);
  assert.deepEqual(r.push(f.subarray(5))[0], f);
});

test("raw loopback input names ffmpeg's sample format from the helper's header", () => {
  assert.deepEqual(rawInput({ float: true, rate: 48000, channels: 2 }), [
    "-f",
    "f32le",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-i",
    "pipe:0",
  ]);
  assert.equal(rawInput({ float: false, bits: 16, rate: 44100, channels: 2 })[1], "s16le");
  assert.equal(rawInput({ float: false, bits: 24, rate: 48000, channels: 2 })[1], "s24le");
});

test("audio-only is a negotiated mode that starts no video and keeps the sound", async () => {
  const sent = [];
  const audioListeners = new Set();
  const videoWatchers = new Set();
  const started = [];
  const video = {
    running: false,
    capKbps: 0,
    monitor: null,
    setPreset() {},
    setCodecs() {},
    setCap() {
      return 0;
    },
    async start() {
      started.push("video");
      return "libx264";
    },
    async restart() {
      started.push("video");
      return "libx264";
    },
    stop() {},
  };
  const desktop = {
    monitorList: [],
    watchCursor() {},
    watchClipboard() {},
    watchProtected() {},
    setCaptureAllowed() {},
    stopFrameStream() {
      return { ok: true };
    },
  };
  let synced = 0;
  const h = remoteHandlers({
    send: (_ws, m) => sent.push(m),
    desktop,
    clippy: {},
    desktopWatchers: new Set(),
    video,
    videoWatchers,
    recorder: { log() {}, screenWatched() {}, recordingScreen: false },
    access: { controlAllowed: true, remoteOn: true },
    syncAudio() {
      synced++;
    },
    audioListeners,
    monitorRefresh() {},
  });
  const ws = { bufferedAmount: 0, once() {}, _codecs: [] };
  await h.desktop_start(ws, { mode: "audio" });
  assert.equal(sent.at(-1).mode, "audio");
  assert.equal(sent.at(-1).ok, true);
  assert.equal(sent.at(-1).audio, true);
  assert.equal(sent.at(-1).maxKbps, 0);
  assert.equal(audioListeners.has(ws), true, "the socket joins the audio-only listeners");
  assert.equal(videoWatchers.size, 0, "no video viewer was added");
  assert.deepEqual(started, [], "no encoder started");
  assert.equal(ws._audio, true);
  assert.ok(synced >= 1, "sound capture is synced on");

  await h.desktop_stop(ws, {});
  assert.equal(audioListeners.has(ws), false, "stopping releases the audio-only listener");
  assert.equal(videoWatchers.size, 0);
});
