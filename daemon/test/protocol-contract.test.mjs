// The protocol contract, as a test.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  REPO,
  check,
  finish,
  makeTmp,
  openAndHello,
  startDaemon,
  teardown,
  waitForHealth,
} from "./helpers.mjs";
import agentsHandlers from "../src/handlers/agents.js";
import filesHandlers from "../src/handlers/files.js";
import remoteHandlers from "../src/handlers/remote.js";
import sshHandlers from "../src/handlers/ssh.js";
import systemHandlers from "../src/handlers/system.js";
import phoneHandlers from "../src/handlers/phone.js";
import { withSources } from "../src/handlers/sources.js";
import { PROTOCOL_VERSION } from "../src/version.js";

const APP = path.join(REPO, "app", "app", "src", "main", "java", "com", "yasha", "pocketdesk");
const DAEMON = path.join(REPO, "daemon", "src");

function walk(dir, ext) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name), ext) : e.name.endsWith(ext) ? [path.join(dir, e.name)] : []);
}

// The app side: every type it sends must have a handler, every type it handles must be sent.
const handled = new Set(["hello"]);
for (const make of [agentsHandlers, filesHandlers, remoteHandlers, sshHandlers, systemHandlers, phoneHandlers]) {
  for (const k of Object.keys(make({}))) handled.add(k);
}
for (const k of Object.keys(withSources({}, {}))) handled.add(k);

const protocol = fs.readFileSync(path.join(APP, "Protocol.kt"), "utf8");
const sent = new Set([...protocol.matchAll(/put\("type", "([a-z_]+)"\)/g)].map((m) => m[1]));
// serverStart/Stop/Stats build the type from a kind; the app passes these two.
for (const kind of ["bastion", "sshserver"]) for (const op of ["start", "stop", "stats"]) sent.add(`${kind}_${op}`);
check("app sends at least 40 message types", sent.size >= 40);
const unhandled = [...sent].filter((t) => !handled.has(t));
check(`every type the app sends has a daemon handler${unhandled.length ? ": missing " + unhandled.join(", ") : ""}`, unhandled.length === 0);

const ws = fs.readFileSync(path.join(APP, "WsClient.kt"), "utf8");
// The message switch: parsing happens in handle(), the per-type branches on the main thread in applyMessage().
const anchor = ws.indexOf("private fun applyMessage(");
check("WsClient.kt has its message switch, applyMessage()", anchor >= 0);
const body = ws.slice(anchor);
const received = new Set();
for (const m of body.matchAll(/^ {12}("[a-z_]+"(?:, "[a-z_]+")*) ->/gm)) {
  for (const t of m[1].matchAll(/"([a-z_]+)"/g)) received.add(t[1]);
}
const daemonSrc = walk(DAEMON, ".js").map((f) => fs.readFileSync(f, "utf8")).join("\n");
const emitted = new Set([...daemonSrc.matchAll(/type: ["']([a-z_]+)["']/g)].map((m) => m[1]));
check("app handles at least 40 message types", received.size >= 40);
const neverSent = [...received].filter((t) => !emitted.has(t));
check(`every type the app handles is sent by the daemon${neverSent.length ? ": never sent " + neverSent.join(", ") : ""}`, neverSent.length === 0);

// The daemon's wire version is declared once, by the compatibility baseline beside
// daemon/src; server.js reads it through version.js instead of carrying a second literal.
const daemonDir = path.join(REPO, "daemon");
const compat = JSON.parse(fs.readFileSync(path.join(daemonDir, "protocol", "compat.json"), "utf8"));
const serverSource = fs.readFileSync(path.join(daemonDir, "src", "server.js"), "utf8");
check(
  `the daemon speaks the baseline protocol version (v${PROTOCOL_VERSION})`,
  PROTOCOL_VERSION === compat.protocolVersion,
  `daemon v${PROTOCOL_VERSION}, baseline v${compat.protocolVersion}`,
);
check(
  "the server takes its protocol version from version.js",
  /import \{[^}]*PROTOCOL_VERSION[^}]*\} from "\.\/version\.js"/.test(serverSource),
);

// 2. Every handler module is a factory returning an object of message types; a stub context
// lets it build the object without a live server. server.js may also add a few directly.
function stubCtx() {
  const fn = () => stubCtx();
  return new Proxy(fn, {
    get: (_t, prop) => (prop === "then" ? undefined : stubCtx()),
    apply: () => stubCtx(),
  });
}
const handlerTypes = new Set();
const handlersDir = path.join(daemonDir, "src", "handlers");
for (const file of fs
  .readdirSync(handlersDir)
  .filter((f) => f.endsWith(".js"))
  .sort()) {
  const mod = await import(pathToFileURL(path.join(handlersDir, file)).href);
  const produced = typeof mod.default === "function" ? mod.default(stubCtx()) : null;
  if (produced && typeof produced === "object") for (const k of Object.keys(produced)) handlerTypes.add(k);
  else if (typeof mod.default === "function") {
    const text = fs.readFileSync(path.join(handlersDir, file), "utf8");
    for (const m of text.matchAll(/^\s{4}(?:async\s+)?([a-z][a-z0-9_]*)\s*\(/gm)) handlerTypes.add(m[1]);
  }
}
for (const k of Object.keys(withSources({}, {}))) handlerTypes.add(k);
for (const m of serverSource.matchAll(/handlers\.([a-z][a-z0-9_]*)\s*=/g)) handlerTypes.add(m[1]);
const types = [...handlerTypes].sort();
check(`the protocol has message types (${types.length})`, types.length > 200, String(types.length));

// 3. Test coverage, ratcheted by a checked-in list of the messages that have none yet. A type counts as
// covered only as a quoted string literal in another test file: prose in a comment, or a longer type...
const testText = fs
  .readdirSync(path.join(daemonDir, "test"))
  .filter((f) => f.endsWith(".mjs") && f !== "protocol-contract.test.mjs")
  .map((f) => fs.readFileSync(path.join(daemonDir, "test", f), "utf8"))
  .join("\n");
const quoted = (t) => testText.includes(`"${t}"`) || testText.includes(`'${t}'`);
const untested = types.filter((t) => !quoted(t));
const listed = fs
  .readFileSync(path.join(daemonDir, "protocol-untested.txt"), "utf8")
  .split(/\r?\n/)
  .filter(Boolean)
  .sort();

const NEW_GAPS = untested.filter((t) => !listed.includes(t));
check(`no message type is untested without being listed${NEW_GAPS.length ? ": " + NEW_GAPS.join(", ") : ""}`, NEW_GAPS.length === 0);

// The other direction: a listed type that now has a test is a stale entry, and leaving it there
// means the list stops meaning anything.
const STALE = listed.filter((t) => !untested.includes(t));
check(`protocol-untested.txt has no stale entries${STALE.length ? ": " + STALE.map((t) => `${t} is covered now - delete the line`).join("; ") : ""}`, STALE.length === 0);

const unknownListed = listed.filter((t) => !types.includes(t));
check(`the untested list only holds real types${unknownListed.length ? ": " + unknownListed.join(", ") : ""}`, unknownListed.length === 0);
check(
  `untested messages are a known minority (${untested.length} of ${types.length})`,
  untested.length <= Math.ceil(types.length * 0.45),
  `${untested.length}/${types.length}`,
);

// 4. An unknown type is refused with the documented error, and the socket stays usable.
const tmp = makeTmp("rh-contract-");
const port = 8880;
const cliPort = 8881;
const d = startDaemon(port, cliPort, { token: "contract-token", manifests: tmp, dataDir: path.join(tmp, "data") });
try {
  await d.ready;
  await waitForHealth(port);
  const c = await openAndHello(port, "contract-token");
  c.send({ type: "no_such_message_type" });
  const err = await c.next((m) => m.type === "error");
  check(`an unknown type answers "unknown type: <name>" (${err.message})`, err.message === "unknown type: no_such_message_type", err.message);
  check("the documented error names the type the client sent", /no_such_message_type/.test(err.message));
  // The connection must survive a wrong type: a dropped socket would look like a crash to the phone.
  c.send({ type: "sessions_get" });
  const sess = await c.next((m) => m.type === "sessions_get");
  check("the socket still works after an unknown type", Array.isArray(sess.items));
  c.ws.close();
} finally {
  await teardown(tmp);
}
finish();
