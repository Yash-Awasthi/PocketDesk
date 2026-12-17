// iroh transport end to end, direct-only on loopback: pairing ticket, hello over
// the control stream, device-to-key binding, and GOP-per-stream video.
import { check, finish, makeTmp, startDaemon, teardown } from "./helpers.mjs";
import { IrohSocket, ALPN } from "../src/iroh_link.js";

let iroh;
try {
  iroh = await import("@number0/iroh");
} catch {
  console.log("SKIP  @number0/iroh not installed");
  process.exit(0);
}
const { Endpoint, RelayMode, EndpointTicket } = iroh;

const PORT = 8842;
const CLI_PORT = 46842;
const TOKEN = "irohtoken";
const alpn = [...Buffer.from(ALPN)];
const keep = [];

async function endpoint(alpns = []) {
  const b = Endpoint.builder();
  b.applyMinimal();
  b.relayMode(RelayMode.disabled());
  b.alpns(alpns);
  const ep = await b.bind();
  keep.push(ep);
  return ep;
}

const frame = (buf) => {
  const b = Buffer.alloc(4 + buf.length);
  b.writeUInt32BE(buf.length, 0);
  buf.copy(b, 4);
  return b;
};
async function readMsg(recv) {
  const len = Buffer.from(await recv.readExact(4)).readUInt32BE(0);
  return Buffer.from(await recv.readExact(len));
}

/** Dials the daemon and sends a hello; resolves the first reply, or "closed". */
async function dialAndHello(ticket, hello) {
  const ep = await endpoint();
  const conn = await ep.connect(EndpointTicket.fromString(ticket).endpointAddr(), alpn);
  const bi = await conn.openBi();
  await bi.send.writeAll([...frame(Buffer.from(JSON.stringify(hello)))]);
  const reply = await Promise.race([
    readMsg(bi.recv).then((b) => JSON.parse(b.toString())),
    conn.closed().then(() => "closed"),
  ]).catch(() => "closed");
  return { conn, bi, reply };
}

async function main() {
  const tmp = makeTmp("rh-iroh-");
  const d = startDaemon(PORT, CLI_PORT, {
    token: TOKEN,
    manifests: tmp,
    dataDir: ".pocketdesk-irohtest",
    env: { RH_IROH: "local" },
  });
  await d.ready;

  let ticket = null;
  let sawRefresh = false;
  for (let i = 0; i < 50 && !ticket; i++) {
    const html = await fetch(`http://127.0.0.1:${PORT}/pair?k=${TOKEN}`).then((r) => r.text());
    sawRefresh ||= html.includes('http-equiv="refresh"');
    ticket = JSON.parse(Buffer.from(html.match(/pocketdesk:\/\/pair#([\w-]+)/)[1], "base64url").toString()).i;
    if (!ticket) await new Promise((r) => setTimeout(r, 100));
  }
  check("pairing QR carries an iroh ticket", typeof ticket === "string" && ticket.length > 20);
  if (sawRefresh) console.log("  (pair page refreshed itself while iroh was starting)");

  const phone = await dialAndHello(ticket, { type: "hello", token: TOKEN, name: "phone" });
  check(
    "master token over iroh pairs and returns a device token",
    phone.reply?.type === "welcome" && typeof phone.reply.deviceToken === "string",
  );
  check(
    "welcome tells the phone the current iroh ticket",
    typeof phone.reply.iroh === "string" && phone.reply.iroh.length > 20,
  );
  check(
    "welcome lists the daemon's capabilities",
    Array.isArray(phone.reply.caps) &&
      phone.reply.caps.includes("audio_stream") &&
      phone.reply.caps.includes("input_datagram"),
  );
  await phone.bi.send.writeAll([...frame(Buffer.from(JSON.stringify({ type: "device_list" })))]);
  let list;
  do list = JSON.parse((await readMsg(phone.bi.recv)).toString());
  while (list.type !== "device_list");
  const me = list.items.find((x) => x.id === phone.reply.clientId);
  check(
    "device is bound to the iroh key it paired from",
    typeof me?.endpointId === "string" && me.endpointId.length > 20,
  );

  const stolen = await dialAndHello(ticket, { type: "hello", token: phone.reply.deviceToken });
  check("device token from a different iroh key is refused", stolen.reply === "closed");

  const bad = await dialAndHello(ticket, { type: "hello", token: "wrong" });
  check("bad token over iroh is refused", bad.reply === "closed");

  // GOP streams, in process: a keyframe opens a stream led by the cached config.
  const srv = await endpoint([alpn]);
  const cli = await endpoint();
  const accepted = (async () => {
    const inc = await srv.acceptNext();
    const conn = await (await inc.accept()).connect();
    return new IrohSocket(conn, await conn.acceptBi());
  })();
  const conn = await cli.connect(srv.addr(), alpn);
  const bi = await conn.openBi();
  await bi.send.writeAll([...frame(Buffer.from("{}"))]);
  const sock = await accepted;
  const pkt = (n) => Buffer.from([n, n, n]);
  const gopId = async (s) => Buffer.from(await s.readExact(4)).readUInt32BE(0);
  // Without the negotiated capability audio stays on control, as it does for an old phone.
  sock.sendAudio(Buffer.from([7, 8, 9]));
  const legacyAudio = await readMsg(bi.recv);
  check("audio without the capability rides control", legacyAudio.equals(Buffer.from([3, 7, 8, 9])));
  sock._caps.add("audio_stream");
  sock.sendAudio(Buffer.from([1, 2]));
  sock.sendAudio(Buffer.from([4, 5]));
  const audioSt = await conn.acceptUni();
  const audioTag = await gopId(audioSt);
  const a1 = await readMsg(audioSt);
  const a2 = await readMsg(audioSt);
  check(
    "negotiated audio opens one uni stream tagged 0",
    audioTag === 0 && a1.equals(Buffer.from([3, 1, 2])) && a2.equals(Buffer.from([3, 4, 5])),
  );
  sock._audioDead = true;
  sock.sendAudio(Buffer.from([6]));
  check("a failed audio stream falls back to control", (await readMsg(bi.recv)).equals(Buffer.from([3, 6])));
  sock.sendVideo(0, pkt(9));
  sock.sendVideo(1, pkt(1));
  sock.sendVideo(2, pkt(2));
  const s1 = await conn.acceptUni();
  const id1 = await gopId(s1);
  const first = [await readMsg(s1), await readMsg(s1), await readMsg(s1)].map((b) => b[0]);
  check("first GOP stream is numbered, then config, key, delta", id1 === 1 && first.join() === "0,1,2");
  sock.sendVideo(1, pkt(3));
  const s2 = await conn.acceptUni();
  const id2 = await gopId(s2);
  const second = [await readMsg(s2), await readMsg(s2)].map((b) => b[0]);
  check("next keyframe opens a new stream that repeats the config", id2 === 2 && second.join() === "0,1");
  sock.onVideoAck(2, 2);
  check("a viewer that has read everything is not late", sock.lagMs() === 0);
  // A viewer that stops reading leaves the GOP unfinished: the next keyframe reports congestion.
  sock.sendVideo(1, Buffer.alloc(4 << 20, 5));
  await new Promise((r) => setTimeout(r, 300));
  check(
    "a GOP still unsent when the next keyframe comes reports congestion",
    sock.sendVideo(1, pkt(6)) === false,
  );
  // Acks say the viewer has not read the newest GOP for 1.6 s: late even with nothing queued here.
  sock.onVideoAck(4, 0);
  await new Promise((r) => setTimeout(r, 1600));
  check(
    "an ack showing the viewer 1.6 s behind reports congestion",
    sock.lagMs() > 1500 && sock.sendVideo(1, pkt(7)) === false,
  );
  const datagrams = [];
  sock.on("message", (m) => {
    try {
      datagrams.push(JSON.parse(m.toString()));
    } catch {}
  });
  const datagram = (fx) => [...Buffer.from(JSON.stringify({ type: "desktop_mouse", fx, fy: 0.2 }))];
  conn.sendDatagram(datagram(0.1));
  await new Promise((r) => setTimeout(r, 100));
  check("datagrams before authentication are ignored", datagrams.length === 0);
  sock._authed = true;
  conn.sendDatagram(datagram(0.15));
  await new Promise((r) => setTimeout(r, 100));
  check("datagrams without the negotiated capability are ignored", datagrams.length === 0);
  sock._caps.add("input_datagram");
  conn.sendDatagram(datagram(0.3));
  for (let i = 0; i < 20 && !datagrams.length; i++) await new Promise((r) => setTimeout(r, 50));
  check(
    "authenticated datagram reaches the message path",
    datagrams.at(-1)?.type === "desktop_mouse" && datagrams.at(-1)?.fx === 0.3,
  );
  conn.sendDatagram([
    ...Buffer.from(JSON.stringify({ type: "desktop_mouse", fx: 0.5, fy: 0.5, click: "left" })),
  ]);
  conn.sendDatagram([...Buffer.from(JSON.stringify({ type: "desktop_mouse", wheel: -120 }))]);
  conn.sendDatagram(datagram(0.4));
  for (let i = 0; i < 20 && datagrams.at(-1)?.fx !== 0.4; i++) await new Promise((r) => setTimeout(r, 50));
  check(
    "only absolute pointer moves are taken from datagrams",
    datagrams.at(-1)?.fx === 0.4 && !datagrams.some((d) => d.click || d.wheel),
  );
  const moved = (fx, seq) => [...Buffer.from(JSON.stringify({ type: "desktop_mouse", fx, fy: 0.2, seq }))];
  conn.sendDatagram(moved(0.6, 2));
  for (let i = 0; i < 20 && datagrams.at(-1)?.fx !== 0.6; i++) await new Promise((r) => setTimeout(r, 50));
  conn.sendDatagram(moved(0.8, 1));
  await new Promise((r) => setTimeout(r, 100));
  check("an older datagram move is ignored", datagrams.at(-1)?.fx === 0.6);
  conn.sendDatagram(moved(0.7, 3));
  for (let i = 0; i < 20 && datagrams.at(-1)?.fx !== 0.7; i++) await new Promise((r) => setTimeout(r, 50));
  check("a newer datagram move is applied", datagrams.at(-1)?.fx === 0.7);
  // 1e999 parses to Infinity; it must not become the floor every later move is compared against.
  conn.sendDatagram([...Buffer.from('{"type":"desktop_mouse","fx":0.75,"fy":0.2,"seq":1e999}')]);
  await new Promise((r) => setTimeout(r, 100));
  conn.sendDatagram(moved(0.9, 4));
  for (let i = 0; i < 20 && datagrams.at(-1)?.fx !== 0.9; i++) await new Promise((r) => setTimeout(r, 50));
  check("a non-finite seq does not block later moves", datagrams.at(-1)?.fx === 0.9);
  sock.close();

  await teardown(tmp);
  finish();
  process.exit(0); // live endpoints would otherwise keep the process up
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
