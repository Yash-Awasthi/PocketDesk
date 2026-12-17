/** iroh transport: a phone dials this PC by its public key from any network. */
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { writeFileAtomic } from "./atomic_write.js";

export const ALPN = "pocketdesk/1";
/** Features each side lists in the handshake; a feature is used only when both sides list it. */
export const CAPS = ["audio_stream", "input_datagram"];
const LAG_LIMIT = 1_500_000; // same backlog limit as the ws video path
const BEHIND_BYTES = 128 << 10;
// Acks trail by up to a quarter second plus one-way delay; past this the picture is stale.
const LATE_MS = 1500;
const MAX_MESSAGE = 8 << 20; // largest control message; checked before auth
const READ_CHUNK = 64 << 10;
const AUDIO_PRIO = 2 ** 31 - 2; // just below control and above every GOP stream
const AUDIO_BACKLOG = 64 << 10; // a few seconds of AAC; older sound is dropped rather than played late
const KIND_CONFIG = 0,
  KIND_KEY = 1;

// The binding drops an endpoint JS no longer references, and every connection with it.
const live = new Set();

/** Binds the endpoint, or resolves null when the optional binding is missing. */
export async function startIroh({ dir, relays, onConnection }) {
  let iroh;
  try {
    iroh = await import("@number0/iroh");
  } catch {
    return null;
  }
  const { Endpoint, RelayMode, SecretKey, EndpointTicket } = iroh;

  const keyFile = path.join(dir, "iroh.key");
  let key;
  try {
    key = SecretKey.fromBytes([...fs.readFileSync(keyFile)]);
  } catch {
    key = SecretKey.generate();
    writeFileAtomic(keyFile, Buffer.from(key.toBytes()), { mode: 0o600 });
  }

  const b = Endpoint.builder();
  if (relays === "off") {
    b.applyMinimal();
    b.relayMode(RelayMode.disabled());
  } else if (Array.isArray(relays) && relays.length) {
    b.applyMinimal();
    b.relayMode(RelayMode.customFromUrls(relays));
  } else b.applyN0();
  b.secretKey(key.toBytes());
  b.alpns([[...Buffer.from(ALPN)]]);
  const ep = await b.bind();
  live.add(ep);

  (async () => {
    for (;;) {
      let inc;
      try {
        inc = await ep.acceptNext();
      } catch {
        return;
      }
      if (!inc) return;
      (async () => {
        const conn = await (await inc.accept()).connect();
        const bi = await conn.acceptBi();
        onConnection(new IrohSocket(conn, bi), conn.remoteId().toString());
      })().catch(() => {});
    }
  })();

  // Polled rather than watched: the binding's watchAddr panics outside its runtime.
  return {
    id: ep.id().toString(),
    /** Dials another PocketDesk daemon by its ticket, as this PC's own iroh identity. */
    dial: (ticket, pin) => new IrohClient(ep, EndpointTicket, ticket, pin),
    ticket: () => EndpointTicket.fromAddr(ep.addr()).toString(),
    /** The endpoint id a ticket points at, which is the identity to pin. */
    ticketId: (t) => EndpointTicket.fromString(t).endpointAddr().id().toString(),
    async close() {
      live.delete(ep);
      await ep.close().catch(() => {});
    },
  };
}

function frame(payload) {
  const b = Buffer.allocUnsafe(4 + payload.length);
  b.writeUInt32BE(payload.length, 0);
  payload.copy(b, 4);
  return b;
}

/** Ping/pong keepalive over iroh: idle NAT/relay state is detected as dead and redialled.
 *  `io` must expose send(data), close(code, reason) and an "message" event. */
function keepalive(io) {
  const INTERVAL = 20_000; // send a ping every 20 s while the link is otherwise idle
  const TIMEOUT = 10_000; // close if a ping goes unanswered for 10 s
  let lastPong = Date.now();
  let awaiting = false;
  let pingAt = 0;
  const timer = setInterval(() => {
    const now = Date.now();
    if (awaiting && now - pingAt > TIMEOUT) {
      io.close(1006, "keepalive timeout");
      return;
    }
    if (now - lastPong > INTERVAL) {
      awaiting = true;
      pingAt = now;
      io.send(JSON.stringify({ type: "desktop_ping", t: now }));
    }
  }, INTERVAL);
  timer.unref?.();
  io._pingTimer = timer;
  io.on("message", (m) => {
    try {
      const j = JSON.parse(m);
      if (j.type === "desktop_pong" && typeof j.t === "number" && pingAt > 0 && j.t === pingAt) {
        lastPong = Date.now();
        awaiting = false;
      }
    } catch {}
  });
}

/**
 * Only absolute pointer moves may arrive unreliably: a lost or reordered one is corrected by the next,
 * while clicks, keys and relative moves must not be lost.
 */
function parsePointerMove(buf) {
  let m;
  try {
    m = JSON.parse(buf.toString());
  } catch {
    return null;
  }
  if (
    m?.type !== "desktop_mouse" ||
    !(typeof m.fx === "number" || typeof m.x === "number") ||
    m.click != null ||
    m.wheel != null ||
    m.hwheel != null ||
    m.press != null ||
    m.button != null
  )
    return null;
  return m;
}

/** Length-prefixed frames read in large chunks instead of one native read per field. */
export class FrameReader {
  constructor(recv, max = MAX_MESSAGE, chunk = READ_CHUNK) {
    this.recv = recv;
    this.max = max;
    this.buf = Buffer.allocUnsafe(chunk);
    this.start = 0;
    this.end = 0;
  }

  async _fill() {
    if (this.start === this.end) {
      this.start = 0;
      this.end = 0;
    } else if (this.end === this.buf.length) {
      this.buf.copy(this.buf, 0, this.start, this.end);
      this.end -= this.start;
      this.start = 0;
    }
    const space = this.buf.length - this.end;
    if (space <= 0) return false;
    const data = await this.recv.read(space);
    const n = data?.length ?? 0;
    if (!n) return false;
    this.buf.set(data, this.end);
    this.end += n;
    return true;
  }

  async _readInto(out, offset, length) {
    let got = 0;
    while (got < length) {
      // A keyframe larger than the buffer would take one read per chunk; read its tail in one call.
      if (this.start === this.end && length - got >= this.buf.length) {
        const rest = await this.recv.readExact(length - got);
        out.set(rest, offset + got);
        return;
      }
      if (this.start === this.end && !(await this._fill())) throw new Error("stream ended mid-frame");
      const n = Math.min(this.end - this.start, length - got);
      this.buf.copy(out, offset + got, this.start, this.start + n);
      this.start += n;
      got += n;
    }
  }

  /** Reads exactly `n` bytes, keeping any following bytes buffered for the next frame. */
  async readBytes(n) {
    const out = Buffer.allocUnsafe(n);
    await this._readInto(out, 0, n);
    return out;
  }

  /** Reads one frame, or null at a clean end of stream. Oversized frames throw before buffering. */
  async readFrame() {
    while (this.end - this.start < 4) {
      if (!(await this._fill())) {
        if (this.end === this.start) return null;
        throw new Error("stream ended mid-frame");
      }
    }
    const len = this.buf.readUInt32BE(this.start);
    if (len > this.max) {
      const e = new Error("message too big");
      e.tooBig = true;
      throw e;
    }
    this.start += 4;
    const out = Buffer.allocUnsafe(len);
    await this._readInto(out, 0, len);
    if (this.start === this.end) {
      this.start = 0;
      this.end = 0;
    }
    return out;
  }
}

/** Serialized writes to one send stream; `queued` counts bytes not yet accepted by it. */
function streamWriter(stream) {
  const w = { queued: 0, dead: false };
  let pending = [];
  let pendingBytes = 0;
  let running = null;
  const dropPending = () => {
    if (!pendingBytes) return;
    w.queued -= pendingBytes;
    pending = [];
    pendingBytes = 0;
  };
  const drain = async () => {
    while (!w.dead && pending.length) {
      const batch = pending.length === 1 ? pending[0] : Buffer.concat(pending, pendingBytes);
      const bytes = pendingBytes;
      pending = [];
      pendingBytes = 0;
      const ok = await stream.writeAll(Array.from(batch)).then(
        () => true,
        () => false,
      );
      if (!ok) w.dead = true;
      w.queued -= bytes;
    }
    dropPending();
    running = null;
  };
  w.write = (buf) => {
    if (w.dead) return;
    w.queued += buf.length;
    pending.push(buf);
    pendingBytes += buf.length;
    if (!running) running = drain();
  };
  w.reset = () => {
    if (w.dead) return;
    w.dead = true;
    dropPending();
    stream.reset(0n).catch(() => {});
  };
  w.finish = () => {
    if (w.dead) return;
    const wait = running ?? Promise.resolve();
    wait.then(() => {
      if (!w.dead) stream.finish().catch(() => {});
    });
  };
  return w;
}

/**
 * The dialling side, shaped like a ws client: "open", "message" (data, isBinary), "close" (code, reason)
 * and "error".
 */
export class IrohClient extends EventEmitter {
  constructor(ep, EndpointTicket, ticket, pin) {
    super();
    this.readyState = 0;
    this.bufferedAmount = 0;
    this._progress = { g: 0, f: 0 };
    (async () => {
      const addr = EndpointTicket.fromString(ticket).endpointAddr();
      // The pin, once known, is the only identity this link may talk to: a ticket alone
      // could have been swapped, while the TLS cert here authenticates the connection, not the PC.
      const expected = pin || addr.id().toString();
      const attempt = ep.connect(addr, [...Buffer.from(ALPN)]);
      let timer;
      let conn;
      try {
        conn = await Promise.race([
          attempt,
          new Promise((_, rej) => {
            timer = setTimeout(() => rej(new Error("iroh connect timed out")), 15000);
            timer.unref?.();
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      attempt.then(
        (late) => {
          if (late !== conn) {
            try {
              late.close(BigInt(0), []);
            } catch {}
          }
        },
        () => {},
      );
      if (this.readyState === 3) {
        try {
          conn.close(BigInt(0), []);
        } catch {}
        return;
      }
      if (conn.remoteId().toString() !== expected) {
        try {
          conn.close(BigInt(4003), [...Buffer.from("endpoint id mismatch")]);
        } catch {}
        this.conn = conn;
        this._end(4003, "endpoint id mismatch");
        return;
      }
      this.conn = conn;
      const bi = await conn.openBi();
      if (this.readyState === 3) {
        try {
          conn.close(BigInt(0), []);
        } catch {}
        return;
      }
      this._ctl = streamWriter(bi.send);
      this.readyState = 1;
      this.emit("open");
      keepalive(this);
      conn.closed().then(
        (r) => this._end(1006, r),
        () => this._end(1006, ""),
      );
      this._videoLoop(conn).catch(() => {});
      this._ackTimer = setInterval(() => {
        const p = this._progress;
        if (p.g && p !== this._acked) {
          this._acked = p;
          this.send(JSON.stringify({ type: "video_ack", g: p.g, f: p.f }));
        }
      }, 250);
      const control = new FrameReader(bi.recv);
      for (;;) {
        const m = await control.readFrame();
        if (!m) throw new Error("stream closed");
        // PC sound rides on control as [3, ...adts]; JSON always starts with "{".
        this.emit("message", m, m[0] === 3);
      }
    })().catch((e) => {
      try {
        this.conn?.close(BigInt(1006), [...Buffer.from("link error")]);
      } catch {}
      if (this.readyState === 0) this.emit("error", e);
      this._end(1006, e?.message || "");
    });
  }

  async _videoLoop(conn) {
    let current = null;
    let currentG = 0;
    for (;;) {
      const st = await conn.acceptUni();
      (async () => {
        const reader = new FrameReader(st);
        const g = (await reader.readBytes(4)).readUInt32BE(0);
        // 0 is the long-lived audio stream; it never replaces the active GOP stream.
        if (g === 0) {
          for (;;) {
            const m = await reader.readFrame();
            if (!m) return;
            this.emit("message", m, true);
          }
        }
        // Newer GOP streams have higher priority, so an older header can arrive second; it must not win.
        if (g <= currentG) {
          st.stop(0n).catch(() => {});
          return;
        }
        current?.stop(0n).catch(() => {});
        current = st;
        currentG = g;
        let f = 0;
        this._progress = { g, f };
        for (;;) {
          if (current !== st) return;
          const m = await reader.readFrame();
          if (!m || current !== st) return;
          this.emit("message", m, true);
          this._progress = { g, f: ++f };
        }
      })().catch(() => {});
    }
  }

  send(data) {
    if (this.readyState !== 1) return;
    this._ctl.write(frame(Buffer.isBuffer(data) ? data : Buffer.from(String(data))));
  }

  close(code = 1000, reason = "") {
    try {
      this.conn?.close(BigInt(code), [...Buffer.from(String(reason))]);
    } catch {}
    this._end(code, reason);
  }

  terminate() {
    this.close(1006);
  }

  _end(code, reason) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    clearInterval(this._ackTimer);
    clearInterval(this._pingTimer);
    this.emit("close", code, Buffer.from(String(reason || "")));
  }
}

/** ws-compatible surface over one iroh connection: send, close, readyState, "message"/"close" events. */
export class IrohSocket extends EventEmitter {
  constructor(conn, bi) {
    super();
    this.conn = conn;
    this.readyState = 1;
    this._authed = false;
    this._caps = new Set();
    keepalive(this);
    this._ctl = streamWriter(bi.send);
    // Replies and terminal output must not queue behind video; GOP streams count up from 1.
    bi.send.setPriority(2 ** 31 - 1).catch(() => {});
    this._gop = null;
    this._config = null;
    this._prio = 0;
    this._gops = []; // { id, times: send time of each packet } for GOPs the viewer may still be reading
    this._ack = null;
    this._opening = Promise.resolve();
    this._audioWriter = null;
    this._audioOpening = false;
    this._audioDead = false;
    this._audioQueue = [];
    this._audioQueued = 0;
    this._lastMoveSeq = -Infinity;
    this._readLoop(bi.recv)
      .catch(() => {})
      .finally(() => this._closed(1006));
    this._acceptUploads().catch(() => {});
    if (typeof this.conn.readDatagram === "function") this._datagramLoop().catch(() => {});
    conn.closed().then(
      () => this._closed(1006),
      () => this._closed(1006),
    );
  }

  /** Unreliable input messages from the phone, after the handshake has authenticated the connection. */
  async _datagramLoop() {
    for (;;) {
      let d;
      try {
        d = await this.conn.readDatagram();
      } catch {
        return;
      }
      if (!this._authed || !this._caps?.has("input_datagram") || !d?.length) continue;
      const buf = Buffer.from(d);
      const move = parsePointerMove(buf);
      if (!move) continue;
      if (typeof move.seq === "number" && Number.isFinite(move.seq)) {
        if (move.seq <= this._lastMoveSeq) continue;
        this._lastMoveSeq = move.seq;
      }
      this.emit("message", buf);
    }
  }

  /** The viewer read `f` packets of GOP `g`. */
  onVideoAck(g, f) {
    this._ack = { g, f };
    while (this._gops.length > 1 && this._gops[0].id < g) this._gops.shift();
  }

  /**
   * How long the oldest packet the viewer has not read yet has been in flight, including what QUIC and the
   * relay buffer out of the daemon's sight.
   */
  lagMs(now = Date.now()) {
    if (!this._ack) return 0;
    const { g, f } = this._ack;
    const i = this._gops.findIndex((x) => x.id === g);
    const next = i < 0 ? this._gops[0] : f < this._gops[i].times.length ? null : this._gops[i + 1];
    const t = i >= 0 && f < this._gops[i].times.length ? this._gops[i].times[f] : next?.times[0];
    return t === undefined ? 0 : now - t;
  }

  /** Control backlog; the video path keeps its own per-GOP accounting. */
  get bufferedAmount() {
    return this._ctl.queued;
  }

  async _readLoop(recv) {
    const reader = new FrameReader(recv);
    for (;;) {
      let m;
      try {
        m = await reader.readFrame();
      } catch (e) {
        if (e?.tooBig) {
          this.close(1009, "message too big");
          return;
        }
        throw e;
      }
      if (!m) return;
      this.emit("message", m);
    }
  }

  /** A sharing phone sends its screen the way the daemon sends the desktop: one uni stream per GOP, read here as binary messages. */
  async _acceptUploads() {
    for (;;) {
      const st = await this.conn.acceptUni();
      (async () => {
        const reader = new FrameReader(st);
        await reader.readBytes(4); // GOP number; the phone finishes one GOP before opening the next
        for (;;) {
          const m = await reader.readFrame();
          if (!m) return;
          this.emit("message", m, true);
        }
      })().catch(() => {});
    }
  }

  send(data) {
    if (this.readyState !== 1) return;
    this._ctl.write(frame(Buffer.isBuffer(data) ? data : Buffer.from(String(data))));
  }

  /** Queues one desktop video packet. */
  sendVideo(kind, data) {
    if (this.readyState !== 1) return true;
    const pkt = Buffer.allocUnsafe(1 + data.length);
    pkt[0] = kind;
    data.copy(pkt, 1);
    if (kind === KIND_CONFIG) {
      this._config = pkt;
      return true;
    }
    if (kind === KIND_KEY) {
      const prev = this._gop;
      this._gop = null;
      // An unfinished GOP is useless once a newer keyframe exists, and a link that cannot finish one GOP
      // before the next is slower than the stream.
      const late = this.lagMs() > LATE_MS;
      const behind = !!prev && !prev.dead && (prev.queued > BEHIND_BYTES || late);
      if (prev) {
        if (prev.queued > 0 || late) prev.reset();
        else prev.finish();
      }
      const head = this._config;
      const gop = { id: this._gops.length ? this._gops.at(-1).id + 1 : 1, times: [] };
      this._gops.push(gop);
      if (this._gops.length > 30) this._gops.shift();
      const now = Date.now();
      if (head) gop.times.push(now);
      gop.times.push(now);
      this._opening = this._opening
        .then(async () => {
          // A previous keyframe may still be in this chain, before it became this._gop.
          const pending = this._gop;
          if (pending) {
            if (pending.queued > 0 || late) pending.reset();
            else pending.finish();
            this._gop = null;
          }
          if (this.readyState !== 1) return;
          const st = await this.conn.openUni();
          if (this.readyState !== 1) {
            st.reset(0n).catch(() => {});
            return;
          }
          await st.setPriority(++this._prio).catch(() => {});
          this._gop = streamWriter(st);
          const id = Buffer.alloc(4);
          id.writeUInt32BE(gop.id, 0);
          this._gop.write(id);
          if (head) this._gop.write(frame(head));
          this._gop.write(frame(pkt));
        })
        .catch(() => {});
      return !behind;
    }
    const gop = this._gop;
    if (gop && !gop.dead && gop.queued > LAG_LIMIT) {
      gop.reset();
      return false;
    }
    this._gops.at(-1)?.times.push(Date.now());
    // Chained so deltas stay behind a GOP stream that is still opening.
    this._opening = this._opening.then(() => {
      if (this._gop && !this._gop.dead) this._gop.write(frame(pkt));
    });
    return true;
  }

  /** PC sound as [3, ...adts]: on its own uni stream when negotiated, else on control. */
  sendAudio(adts) {
    if (this.readyState !== 1) return;
    const pkt = Buffer.allocUnsafe(1 + adts.length);
    pkt[0] = 3;
    adts.copy(pkt, 1);
    // A stream that failed to open or write falls back to control rather than going silent.
    if (!this._caps?.has("audio_stream") || this._audioDead || this._audioWriter?.dead) {
      if (this._ctl.dead || this._ctl.queued > 1_000_000) return;
      this._ctl.write(frame(pkt));
      return;
    }
    if ((this._audioWriter?.queued ?? 0) + this._audioQueued > AUDIO_BACKLOG) return;
    this._audioQueued += pkt.length;
    this._audioQueue.push(pkt);
    this._openAudio();
  }

  /** Opens the audio uni stream once, tagged with u32 0; frames queued before it opened follow it in order. */
  _openAudio() {
    if (this._audioOpening || this._audioWriter || this._audioDead) return;
    this._audioOpening = true;
    this.conn
      .openUni()
      .then(async (st) => {
        if (this.readyState !== 1) {
          this._audioDead = true;
          this._audioQueue = [];
          this._audioQueued = 0;
          st.reset(0n).catch(() => {});
          return;
        }
        await st.setPriority(AUDIO_PRIO).catch(() => {});
        const w = streamWriter(st);
        this._audioWriter = w;
        const tag = Buffer.alloc(4);
        tag.writeUInt32BE(0, 0);
        w.write(tag);
        const queued = this._audioQueue;
        this._audioQueue = [];
        for (const pkt of queued) {
          w.write(frame(pkt));
          this._audioQueued -= pkt.length;
        }
      })
      .catch(() => {
        this._audioDead = true;
        this._audioQueue = [];
        this._audioQueued = 0;
      })
      .finally(() => {
        this._audioOpening = false;
      });
  }

  close(code = 1000, reason = "") {
    if (this.readyState !== 1) return;
    try {
      this.conn.close(BigInt(code), [...Buffer.from(String(reason))]);
    } catch {}
    this._closed(code);
  }

  _closed(code) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    try {
      this.conn?.close(BigInt(code), [...Buffer.from("")]);
    } catch {}
    clearInterval(this._pingTimer);
    this._gop?.reset();
    this._audioDead = true;
    this._audioQueue = [];
    this._audioQueued = 0;
    this._audioWriter?.reset();
    this.emit("close", code);
  }
}
