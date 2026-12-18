import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { WebSocketServer } from "ws";
import * as registry from "./registry.js";
import * as sessions from "./sessions.js";
import * as chat from "./chat.js";
import { createPluginManager } from "./plugins.js";
import * as proposals from "./proposals.js";
import * as sessionStore from "./session-store.js";
import * as cliServer from "./cli-server.js";
import { PowerManager, normalizeAwakeMode } from "./power_manager.js";
import { createActivityMonitor } from "./activity.js";
import { StreamJsonParser } from "./stream_json_parser.js";
import { DesktopController, gateFailureReason, toFraction } from "./desktop_capture.js";
import { Clippy, clippyDataDir } from "./clippy.js";
import { createAccess } from "./access.js";
import { wakeTargets } from "./wake.js";
import { Recorder, RECORD_FLAG } from "./recorder.js";
import { DesktopVideo } from "./desktop_video.js";
import { DesktopAudio } from "./desktop_audio.js";
import * as promptQueue from "./prompt_queue.js";
import * as agentTodos from "./agent_todos.js";
import * as scheduler from "./scheduler.js";
import * as approvalGuard from "./approval_guard.js";
import * as statsUsage from "./stats_usage.js";
import * as devices from "./devices.js";
import * as timeline from "./timeline.js";
import { currentPolicy, refusalFor } from "./policy.js";
import { EVENT_IDS, logEvent } from "./eventlog.js";
import * as totp from "./totp.js";
import * as pairing_budget from "./pairing_budget.js";
import agentsHandlers from "./handlers/agents.js";
import filesHandlers from "./handlers/files.js";
import remoteHandlers from "./handlers/remote.js";
import sshHandlers from "./handlers/ssh.js";
import systemHandlers from "./handlers/system.js";
import phoneHandlers, { phoneBinary } from "./handlers/phone.js";
import phoneAdbHandlers, { bridge as adbBridge } from "./handlers/phone_adb.js";
import { PhoneDav } from "./phone_dav.js";
import phoneSyncHandlers from "./handlers/phone_sync.js";
import pcPadHandlers from "./handlers/pc_pad.js";
import displayHandlers from "./handlers/display.js";
import computersHandlers from "./handlers/computers.js";
import kvmHandlers from "./handlers/kvm.js";
import { withSources } from "./handlers/sources.js";
import { startIroh, CAPS } from "./iroh_link.js";
import { configDir, configPath, saveConfig } from "./config.js";
import { createTransport, guardRequest, isLoopback, tlsEnabled } from "./http/transport.js";
import { createStatic, withPcMetas } from "./http/static.js";
import { createRoutes } from "./http/routes.js";
import { lastError, recordLastError } from "./last_error.js";
import { PROTOCOL_VERSION } from "./version.js";

const HELLO_TIMEOUT = 10_000;
// Distinct from auth and policy closes so the phone can say "upgrade needed" instead of "bad token".
const PROTOCOL_MISMATCH_CLOSE = 4026;
const pluginDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "plugins");
const CONSOLE = Boolean(process.env.RH_CONSOLE);
const AUDIT_LOG = path.join(configDir, "console-audit.log");
// While control is paused a phone may only look: these read/view/refuse/stop ops stay allowed,
// everything else (terminals, files, agents, power, approvals) is refused, including later handlers.
const PAUSE_ALLOWED = new Set([
  "sessions",
  "sessions_get",
  "sessions_scan",
  "attach",
  "detach",
  "chat_history",
  "chat_search",
  "auth_status",
  "detect",
  "plan_get",
  "apps_discover",
  "model_list",
  "activity_list",
  "prompt_queue",
  "todos_get",
  "todos_status",
  "schedule_list",
  "approval_waiting",
  "usage_list",
  "usage_get",
  "recordings_list",
  "recording_get",
  "fs",
  "fread",
  "fs_search",
  "fs_zip",
  "fs_thumb",
  "git_status",
  "git_diff",
  "git_log",
  "git_branches",
  "mention",
  "desktop_start",
  "desktop_ping",
  "desktop_pong",
  "desktop_monitors",
  "video_ack",
  "desktop_stop",
  "desktop_frame",
  "desktop_status",
  "desktop_permissions",
  "desktop_mouse",
  "desktop_key",
  "desktop_type",
  "sources_list",
  "pc_list",
  "kvm_get",
  "kvm_in",
  "bastion_user_list",
  "bastion_host_list",
  "bastion_sessions",
  "bastion_stats",
  "bastion_stop",
  "sshserver_user_list",
  "sshserver_sessions",
  "sshserver_stats",
  "sshserver_stop",
  "profile_list",
  "profile_disconnect",
  "hostkey_list",
  "sshkey_list",
  "mproto_status",
  "phone_watch",
  "phone_unwatch",
  "phone_share_start",
  "phone_share_stop",
  "phone_share_end",
  "phone_apps",
  "phone_input",
  "phone_switch",
  "phone_fs",
  "phone_fs_result",
  "proposal_list",
  "reject",
  "stats",
  "fb_status",
  "fb_config_list",
  "fb_config_get",
  "fb_skill_list",
  "fb_skill_get",
  "fb_auth_status",
  "fb_accounts",
  "stream_parse",
  "stream_stats",
  "doctor",
  "device_list",
  "history_list",
  "history_get",
  "agent_panel",
  "agent_doc",
  "accounts_list",
  "clippy_status",
  "clippy_latest",
]);
const AUDIT_SKIP = new Set([
  "in",
  "resize",
  "video_ack",
  "desktop_ping",
  "desktop_frame",
  "desktop_mouse",
  "desktop_key",
  "desktop_type",
  "phone_input",
]);

/** One line per action on the SYSTEM endpoint, in its admin-only directory. */
function audit(ws, msg) {
  if (
    AUDIT_SKIP.has(msg.type) ||
    ((msg.type === "fread" || msg.type === "fwrite") && (msg.offset || msg.append))
  )
    return;
  const pick = (k) => (typeof msg[k] === "string" ? msg[k].slice(0, 500) : undefined);
  try {
    if (fs.statSync(AUDIT_LOG, { throwIfNoEntry: false })?.size > 5 << 20)
      fs.renameSync(AUDIT_LOG, AUDIT_LOG + ".1");
    fs.appendFileSync(
      AUDIT_LOG,
      JSON.stringify({
        at: new Date().toISOString(),
        device: ws._clientId,
        type: msg.type,
        harness: pick("harness"),
        path: pick("path"),
        cwd: pick("cwd"),
      }) + "\n",
      { mode: 0o600 },
    );
  } catch {
    /* auditing must never block the action */
  }
}

function allSessions() {
  // Attention-first ordering (c9watch): permission-waiting and running
  // sessions surface to the top so an agent stuck on approval is unmissable.
  const rank = { waiting: 0, running: 1, error: 2 };
  const all = [...sessions.summary(), ...chat.summary()];
  return all.sort((a, b) => (rank[a.state] ?? 9) - (rank[b.state] ?? 9));
}

let liveWss = null;
let stopping = null;

/** Shutdown: closes every client and refuses new ones, which could otherwise start work nothing will clean up. */
export function closeClients(code, reason) {
  stopping = { code, reason };
  for (const ws of liveWss?.clients ?? [])
    try {
      ws.close(code, reason);
    } catch {}
}

export function start(config, { onTokenRotated } = {}) {
  const { port, token: _token, tls, iroh: irohCfg } = config;
  let token = _token;
  let tokenVersion = 0;
  const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
  const staticFiles = createStatic(publicDir);

  function lanAddress() {
    const all = Object.values(os.networkInterfaces())
      .flat()
      .filter((ni) => ni?.family === "IPv4" && !ni.internal)
      .map((ni) => ni.address);
    // The address the QR and the hub link carry must be the one a phone on the same Wi-Fi can dial, so the
    // usual home ranges win in order.
    const pick = (re) => all.find((a) => re.test(a));
    return (
      pick(/^192\.168\./) ??
      pick(/^10\./) ??
      pick(/^172\.(1[6-9]|2\d|3[01])\./) ??
      all.find((a) => !a.startsWith("169.254.")) ??
      "localhost"
    );
  }

  let pairLink = "";
  let pairHub = "";
  let pairFp = "";
  let irohTicket = "";
  let irohEp = null;
  /**
   * The hub page as this machine's own browser gets it: signed in, with the pairing QR, the security
   * switches and the device list on its This PC page.
   */
  const pageForPc = () => {
    // The address and relay change with the network, so the QR is rebuilt from the current ticket.
    const t = irohEp?.ticket();
    if (t && t !== irohTicket) {
      irohTicket = t;
      buildPair(useTls);
    }
    return withPcMetas(staticFiles.page, { token, pairLink, pairHub, pairFp });
  };
  // Rebuilt on token rotation and when iroh answers, so the QR never shows a dead token or address.
  function buildPair(useTls, fingerprint = pairFp) {
    pairFp = fingerprint;
    const url = `${useTls ? "wss" : "ws"}://${lanAddress()}:${port}/ws`;
    const payload = Buffer.from(
      JSON.stringify({
        u: url,
        t: token,
        f: fingerprint || "",
        i: irohTicket || undefined,
        n: process.env.RH_LABEL || undefined,
      }),
      "utf8",
    ).toString("base64url");
    pairLink = `pocketdesk://pair#${payload}`;
    // The same hub in a plain browser (a phone without the app, or a tablet): the page reads #t=.
    pairHub = `${useTls ? "https" : "http"}://${lanAddress()}:${port}/#t=${token}`;
  }

  // Deferred startup: listening and /health must not wait for the registry scan, which spawns
  // ~60 version probes and blocks the loop for seconds on Windows.
  let bootstrapPromise = null;
  function bootstrap() {
    if (!bootstrapPromise)
      bootstrapPromise = (async () => {
        await registry.scan(broadcast);
        console.log("  registry scanned");
        // Load plugins
        await plugins.discover(pluginDir);
        await plugins.startAll();
        const loaded = plugins.list();
        if (loaded.length) console.log(`  plugins: ${loaded.map((p) => p.name).join(", ")}`);
      })().catch((e) => console.log(`  bootstrap failed: ${e?.message || e}`));
    return bootstrapPromise;
  }

  // Local, token-gated settings the pair page drives.
  function localSettings(req, res) {
    const key = new URL(req.url, "http://x").searchParams.get("k") || "";
    const kb = Buffer.from(key),
      tb = Buffer.from(token);
    const keyOk = kb.length === tb.length && crypto.timingSafeEqual(kb, tb);
    if (!isLoopback(req) || !keyOk) {
      res.writeHead(403).end();
      return;
    }
    const path0 = req.url.split("?")[0];
    const reply = (code, obj) => {
      res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(obj));
    };
    const status = () => ({
      hasPassword: access.hasPassword,
      controlAllowed: access.controlAllowed,
      totpEnabled: totp.enabled(),
      recording: recorder.enabled,
      remoteOn: access.remoteOn,
    });
    if (req.method === "GET") {
      if (path0 === "/access") return reply(200, status());
      if (path0 === "/access/devices") return reply(200, { items: devices.list() });
      if (path0 === "/access/audit")
        return reply(200, {
          events: devices.audit(),
          // Said out loud instead of guessed at: these two keep state, not a history.
          categories: [
            { id: "pairing", label: "Pairing", recorded: true },
            { id: "device", label: "Devices", recorded: true },
            {
              id: "policy",
              label: "Policy changes",
              recorded: false,
              reason: "the daemon stores the current switches only",
            },
            {
              id: "totp",
              label: "Two-factor changes",
              recorded: false,
              reason: "totp.json stores the current secret only",
            },
          ],
        });
      return reply(404, { ok: false });
    }
    let body = "";
    req.on("data", (d) => {
      body += d;
      if (body.length > 4096) req.destroy();
    });
    req.on("end", () => {
      try {
        let msg = {};
        try {
          msg = JSON.parse(body || "{}");
        } catch {
          /* empty */
        }
        const id = String(msg.clientId ?? "");
        if (path0 === "/access/control") access.setControlAllowed(msg.allowed !== false);
        else if (path0 === "/access/password")
          access.setPassword(typeof msg.password === "string" ? msg.password : "");
        else if (path0 === "/access/remote") access.setRemoteOn(msg.on !== false);
        else if (path0 === "/access/uninstall") {
          // Detached, because the uninstaller stops this daemon; it may ask for elevation on the PC.
          const script = path.join(process.env.LOCALAPPDATA || "", "PocketDesk", "uninstall.ps1");
          if (process.platform !== "win32" || !fs.existsSync(script))
            return reply(400, {
              ok: false,
              error: "no installed copy to uninstall; run uninstall.sh or remove the checkout",
            });
          const child = spawn(
            "powershell.exe",
            [
              "-NoProfile",
              "-ExecutionPolicy",
              "Bypass",
              "-File",
              script,
              ...(msg.removeData ? ["-RemoveData"] : []),
            ],
            { detached: true, stdio: "ignore" },
          );
          child.on("error", () => {});
          child.unref();
          return reply(200, { ok: true });
        } else if (path0 === "/access/record") {
          if (msg.on) fs.writeFileSync(RECORD_FLAG, "");
          else fs.rmSync(RECORD_FLAG, { force: true });
        } else if (path0 === "/access/devices/revoke") {
          const r = devices.revoke(id);
          if (!r.ok) return reply(404, r);
          disconnectDevice(id);
          // The revoked device knew the pairing token too, so it must change.
          return reply(200, { ...r, pairingToken: rotateToken() });
        } else if (path0 === "/access/devices/note") {
          const r = devices.setNote(id, msg.note);
          return reply(r.ok ? 200 : 404, r);
        } else if (path0 === "/access/devices/allow") {
          const r = devices.allow(id);
          return reply(r.ok ? 200 : 404, r);
        } else if (path0 === "/access/devices/remove") {
          const r = devices.remove(id);
          return reply(r.ok ? 200 : 400, r);
        } else if (path0 === "/access/totp/setup")
          return reply(200, { ok: true, ...totp.setup(os.hostname()) });
        else if (path0 === "/access/totp/enable" || path0 === "/access/totp/disable") {
          const ok =
            path0 === "/access/totp/enable"
              ? totp.enable(String(msg.code ?? ""))
              : totp.disable(String(msg.code ?? ""));
          const recovery = ok && path0 === "/access/totp/enable" ? totp.takeRecovery() : null;
          return reply(ok ? 200 : 400, {
            ok,
            ...status(),
            ...(recovery ? { recovery } : {}),
            ...(ok ? {} : { error: "wrong code" }),
          });
        } else if (path0 === "/access/totp/recover") {
          // Lost authenticator: one unused recovery code turns two-factor off for re-enrollment.
          const ok = totp.recover(String(msg.code ?? ""));
          return reply(ok ? 200 : 400, {
            ok,
            ...status(),
            ...(ok ? {} : { error: "unknown recovery code" }),
          });
        } else return reply(404, { ok: false });
        reply(200, { ok: true, ...status() });
      } catch (e) {
        reply(500, { ok: false, error: String(e?.message || e) });
      }
    });
    return;
  }

  const routes = createRoutes({
    staticFiles,
    pageForPc,
    allSessions,
    bootstrap,
    localSettings,
    token: () => token,
    lastError,
    videoLastError: () => video.lastError || null,
  });

  const requestHandler = (req, res) => {
    if (!guardRequest(req, res)) return;
    try {
      routes.handle(req, res);
    } catch (e) {
      recordLastError("http", e?.message || String(e));
      try {
        if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
        res.end();
      } catch {}
    }
  };

  // Origin check: browsers always send Origin, so cross-origin upgrades are refused (403) before any
  // socket opens; native clients send none. Max payload is a clipboard image (24 MB base64).
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 << 20 });
  liveWss = wss;
  const onUpgrade = (req, socket, head) => {
    const samePath = req.url === "/ws";
    let originOk = true;
    if (req.headers.origin) {
      try {
        const oh = new URL(req.headers.origin).host;
        // Exact same-origin or any loopback origin: webviews and port-forward proxies rewrite Host,
        // and the token gate still authenticates the socket itself.
        originOk = oh === req.headers.host || /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(oh);
      } catch {
        originOk = false;
      }
    }
    if (!samePath || !originOk) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  };

  const useTls = tlsEnabled(tls);
  const transport = createTransport({
    tls,
    tlsOn: useTls,
    port,
    handler: requestHandler,
    onUpgrade,
  });
  const { usbPort } = transport;

  wss.on("connection", (ws, req) => {
    if (stopping) return ws.close(stopping.code, stopping.reason);
    // 4100: the phone shows why and does not keep retrying until it is switched back on.
    if (!access.remoteOn) return ws.close(4100, "remote access is switched off on the PC");
    // Read off `req`: ws exposes the socket as `_socket`, so `ws.socket?.remoteAddress` was always
    // undefined and every client shared one rate-limit counter, locking out the whole LAN.
    const clientIp = (req.socket?.remoteAddress || "unknown").replace(/^::ffff:/, "");
    // What the phone actually arrived on: the iroh socket, the USB port, or the LAN listener.
    const transport = ws._irohId ? "iroh" : req.socket?._usb ? "usb" : "lan";
    ws._subs = new Set();
    ws._remote = clientIp;
    ws._loopback = !req.socket?._usb && (clientIp === "127.0.0.1" || clientIp === "::1");
    ws._authed = false;
    ws._alive = true;
    ws.on("pong", () => {
      ws._alive = true;
    });
    plugins.callHook("onConnect", ws);
    const timer = setTimeout(() => ws.close(4001, "auth timeout"), HELLO_TIMEOUT);
    ws.on("close", () => {
      clearTimeout(timer);
      detachClient(ws);
      plugins.callHook("onDisconnect", ws);
    });
    // An errored socket must record why before it can take the process down.
    ws.on("error", (e) => recordLastError("socket", e?.message || String(e)));
    ws.on("message", (raw, isBinary) => {
      // A hello is tiny; anything big before auth is only there to burn memory and CPU.
      if (!ws._authed && raw.length > 16 << 10) return ws.close(1009, "hello too large");
      if (isBinary) return ws._authed && phoneBinary(ws, raw);
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (!ws._authed && !ws._helloSent) {
        if (msg.type !== "hello") return ws.close(4003, "hello first");
        ws._helloSent = true;
      }
      // Nothing but a hello is answered before auth, so the socket is not kept open to feed plugins and logs.
      // Plugin hook: onMessage (may block or modify); queued per socket so a pipelined message cannot
      // overtake the hello authentication that is still running.
      const run = () =>
        plugins
          .callHook("onMessage", ws, msg)
          .then(({ blocked, msg: next }) => {
            if (blocked) return;
            if (next && typeof next === "object") msg = next;
            if (!ws._authed) {
              if (msg.type !== "hello") return ws.close(4003, "hello first");
              const auth = authenticate(msg, clientIp);
              if (auth?.blocked) {
                ws.close(4029, "too many attempts");
                return;
              }
              if (auth?.totpRequired) {
                if (auth.failed) pairing_budget.fail(clientIp);
                ws.close(4011, "two-factor code required");
                return;
              }
              if (auth?.passwordRequired) {
                if (auth.failed) pairing_budget.fail(clientIp);
                ws.close(4012, "connection password required");
                return;
              }
              if (auth) {
                // A hello that names a protocol version must name ours. Absent is an older app,
                // which is still welcome so an update on one side never locks the other out.
                if (msg.protocolVersion !== undefined && msg.protocolVersion !== PROTOCOL_VERSION) {
                  const found = msg.protocolVersion;
                  send(ws, { type: "protocol_mismatch", expected: PROTOCOL_VERSION, found });
                  logEvent(
                    EVENT_IDS.refused,
                    `protocol version mismatch: expected ${PROTOCOL_VERSION}, found ${JSON.stringify(found)}`,
                  );
                  plugins.callHook("onRefused", ws, {
                    type: "hello",
                    key: "protocol_version",
                    message: "protocol version mismatch",
                  });
                  ws.close(PROTOCOL_MISMATCH_CLOSE, "protocol version mismatch");
                  return;
                }
                pairing_budget.succeed(clientIp);
                // Checked before welcome(), which would re-issue a pairing device's token.
                if (ws._irohId && !devices.claimEndpoint(auth.id, ws._irohId)) {
                  ws.close(4003, "device key mismatch");
                  return;
                }
                const hi = welcome(auth, msg, clientIp, transport);
                if (ws._irohId) devices.claimEndpoint(auth.id, ws._irohId);
                const peerCaps = new Set(
                  Array.isArray(msg.caps) ? msg.caps.filter((c) => typeof c === "string") : [],
                );
                ws._caps = new Set(CAPS.filter((c) => peerCaps.has(c)));
                ws._authed = true;
                clearTimeout(timer);
                ws._clientId = auth.id;
                ws._android = msg.platform === "android";
                ws._platform = typeof msg.platform === "string" ? msg.platform : "";
                ws._name = typeof msg.name === "string" ? msg.name.slice(0, 80) : null;
                send(ws, hi);
                // The console token opens a SYSTEM daemon: once a phone holds its own token, the
                // master token (on screen, in a QR photo, in browser history) stops working.
                if (CONSOLE && auth.pairing) rotateToken();
                // Bind the socket to the credential generation it proved. Stamped after welcome(), which may
                // issue a device token, and after a pairing rotation so a socket is not killed by its own pairing.
                ws._authMaster = Boolean(auth.master);
                ws._authVersion = auth.master ? tokenVersion : devices.credVersion(auth.id);
              } else {
                pairing_budget.fail(clientIp);
                ws.close(4003, "bad token");
              }
              return;
            }
            // A rotated or revoked credential stops working on this very message, not at the next hello.
            if (stale(ws)) return ws.close(4003, "token rotated");
            // F1: any throw inside a handler becomes an unhandled rejection and
            // kills the daemon on modern Node — surface it to the client instead.
            handle(ws, msg).catch((e) => {
              const message = e?.message || String(e);
              recordLastError("daemon", message);
              try {
                send(ws, { type: "error", message: `handler error: ${message}` });
              } catch {}
            });
          })
          .catch(() => {});
      const previous = ws._msgQueue || Promise.resolve();
      ws._msgQueue = previous.then(run, run);
    });
  });

  function broadcast(obj) {
    for (const ws of wss.clients) if (ws._authed && !stale(ws)) send(ws, obj);
  }

  // A slept or dropped phone leaves a half-open TCP the daemon still counts as connected; ping each
  // real ws every 30s and drop any that missed the last pong. iroh sockets self-detect a dead path.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (typeof ws.ping !== "function" || typeof ws.terminate !== "function") continue;
      if (ws._alive === false) {
        ws.terminate();
        continue;
      }
      ws._alive = false;
      try {
        ws.ping();
      } catch {}
    }
  }, 30_000);
  heartbeat.unref();
  wss.on("close", () => clearInterval(heartbeat));

  function detachClient(ws) {
    sessions.detach(ws);
    chat.detach(ws);
  }

  // Sent on every welcome so the phone can wake this PC later, when it cannot reach it at all.
  let wake;
  wakeTargets().then(
    (w) => {
      wake = w;
    },
    () => {},
  );
  function welcome(auth, hello, ip, transport) {
    devices.register(auth.id, { name: hello.name, platform: hello.platform, ip, transport });
    const deviceToken = auth.pairing ? devices.issueToken(auth.id) : undefined;
    // The phone keeps the current iroh address, which also repairs an entry paired from a QR without one.
    const iroh = irohEp?.ticket() || undefined;
    return {
      type: "welcome",
      version: PROTOCOL_VERSION,
      clientId: auth.id,
      deviceToken,
      sessions: allSessions(),
      manifests: registry.list(),
      wake,
      iroh,
      os: process.platform,
      caps: CAPS,
    };
  }

  function disconnectDevice(clientId) {
    for (const client of wss.clients) if (client._clientId === clientId) client.close(4003, "device revoked");
  }

  /** True when the credential this socket authenticated with has since been rotated or revoked. */
  function stale(ws) {
    if (ws._authVersion === undefined) return false; // synthetic ws in tests/handlers never authenticated
    return ws._authMaster
      ? ws._authVersion !== tokenVersion
      : devices.credVersion(ws._clientId) !== ws._authVersion;
  }

  // Master token pairs a new device and gets it its own token; a device token
  // identifies that device. The id is never taken from a client claim alone.
  function authenticate(msg, ip) {
    if (!pairing_budget.allowed(ip)) return { blocked: true };
    if (msg.type !== "hello" || typeof msg.token !== "string") return null;
    const t = msg.token;
    const tb = Buffer.from(token),
      xb = Buffer.from(t);
    const master = xb.length === tb.length && crypto.timingSafeEqual(xb, tb);
    const d = master ? null : devices.byToken(t);
    if (!master && !d) return null;
    // Checked only after a valid token, so the close code never tells a tokenless guesser the password was right.
    if (access.hasPassword) {
      if (msg.password == null || msg.password === "") return { passwordRequired: true };
      if (!access.verifyPassword(msg.password)) return { passwordRequired: true, failed: true };
    }
    if (d) return { id: d.id };
    let id = String(msg.clientId || crypto.randomUUID());
    if (devices.isRevoked(id)) return null;
    // Claiming a paired device's id would replace its token and take over its identity.
    if (devices.hasToken(id)) id = crypto.randomUUID();
    if (!totp.allowsPairing(msg.totp)) {
      return { totpRequired: true, failed: msg.totp !== undefined && msg.totp !== null && msg.totp !== "" };
    }
    return { id, pairing: true, master: true };
  }

  function rotateToken() {
    token = crypto.randomBytes(24).toString("hex");
    tokenVersion++;
    pluginCtx.config.token = token;
    onTokenRotated?.(token);
    buildPair(useTls);
    return token;
  }

  async function handle(ws, msg) {
    // Loaded on first use: the SSH handlers and their ssh2 imports stay out of a start that never
    // uses them. The memoized promise means two SSH messages in flight share one set of managers.
    let h = Object.hasOwn(handlers, msg.type) ? handlers[msg.type] : null;
    if (!h && SSH_TYPES.has(msg.type)) h = (await loadSsh()).handlers[msg.type];
    if (!h) return send(ws, { type: "error", message: `unknown type: ${msg.type}` });
    // The machine owner's kill switch runs before a sense starts or any input moves.
    const refusal = refusalFor(msg.type);
    if (refusal) {
      logEvent(EVENT_IDS.refused, refusal.message);
      plugins.callHook("onRefused", ws, refusal);
      return send(ws, { type: "error", code: refusal.code, key: refusal.key, message: refusal.message });
    }
    if (!access.controlAllowed && !PAUSE_ALLOWED.has(msg.type))
      return send(ws, { type: "error", message: `${msg.type}: control is paused on the PC` });
    if (CONSOLE) audit(ws, msg);
    await h(ws, msg);
  }

  function send(ws, obj) {
    if (stale(ws)) return;
    if (ws.readyState === 1) ws.send(JSON.stringify(obj));
  }

  // ─── Plugin system ───────────────────────────────────────────────────────
  const pluginCtx = {
    sessions,
    chat,
    registry,
    proposals,
    broadcast: null,
    config: { port, token, dataDir: process.env.POCKETDESK_DATA || ".pocketdesk" },
  };
  const plugins = createPluginManager(pluginCtx);
  pluginCtx.broadcast = broadcast; // wire after broadcast is defined

  // ── Absorbed feature managers ──────────────────────────────────────────────
  const power = new PowerManager({ mode: normalizeAwakeMode(process.env.RH_AWAKE || "auto") });
  const activity = createActivityMonitor({
    quietMs: Number(process.env.RH_QUIET_MS) || 20_000,
    onEvent({ id, state }) {
      broadcast({ type: "activity", id, state });
    },
  });
  activity.start();
  power.refresh();

  // ── Stream JSON parser (format-claude-stream: agent JSONL → structured) ──
  const streamParser = new StreamJsonParser();

  // Desktop capture + input, the frame source for rd_/desktop UIs. Frames (~200-300 KB) go straight
  // to each watching ws, too heavy to broadcast; the capture loop runs only while a watcher is attached.
  const desktop = new DesktopController();
  // RedMode is native: clear a protected window's capture flag instead of leaving the mirror see-through.
  desktop.redMode = true;
  // The flag is cleared once and the app's re-applies are swallowed, so the sweep has to run for the whole
  // daemon life: stopping it when the last viewer leaves would leave the app unprotected, and its...
  if (currentPolicy().AllowRemoteControl.allowed !== false) desktop.watchProtected(true);
  const clippy = new Clippy({
    dir: clippyDataDir(),
    enabled: config.clippyEnabled === true,
    onEnabledChange: (on) => {
      config.clippyEnabled = on;
      saveConfig(config);
    },
  });
  // A captured Ctrl+C lands on the PC's system clipboard (so Ctrl+V outside the game works), is pasted into
  // the active window when control is allowed, and is pushed to every connected viewer as clippy_copy with
  // the window it came from.
  clippy.onCopy = async ({ window: win, text, typed, at }) => {
    const clip = typed || text || "";
    if (clip) {
      let copied = false;
      try {
        copied = (await desktop.clipboardSet({ text: clip }))?.ok === true;
      } catch {
        /* best effort */
      }
      // clippy.exe ignores injected keys, so this automatic Ctrl+V cannot feed back into the typed buffer.
      if (copied && access.controlAllowed)
        try {
          await desktop.inputKey({ key: 86, modifiers: [process.platform === "darwin" ? "win" : "ctrl"] });
        } catch {
          /* best effort */
        }
    }
    if (access.controlAllowed)
      for (const w of wss.clients)
        if (w._authed && !w._viewOnly && !w._viewOnlyForced)
          send(w, {
            type: "clippy_copy",
            window: win || "",
            text: text || "",
            typed: typed || "",
            at: at || "",
          });
  };
  // Broadcast clippy state (running / enabled) to every connected viewer so the
  // browser toggle stays in sync with the daemon.
  clippy.onState = (s) => broadcast({ type: "clippy_state", ...s });
  // New terminals take the PC screen's size once the desktop view has listed the monitors.
  const listMonitors = desktop.monitors.bind(desktop);
  desktop.monitors = async () => {
    const r = await listMonitors();
    const p = r.monitors?.find((m) => m.primary) || r.monitors?.[0];
    if (p) sessions.setPcScreen(p.w, p.h);
    return r;
  };
  const access = createAccess(config);
  access.onRemoteChange = (on) => {
    if (!on)
      for (const ws of wss.clients)
        try {
          ws.close(4100, "remote access is switched off on the PC");
        } catch {}
    // The sweep obeys the master switch and machine policy alike: parked when either says off,
    // which drops the cover and monitor gate via _dropCover; re-armed when both allow.
    const armed = Boolean(on) && currentPolicy().AllowRemoteControl.allowed !== false;
    desktop.redMode = armed;
    desktop.watchProtected(armed);
  };
  // Clippy is bundled and controlled by the persisted dashboard toggle.
  if (process.platform === "win32")
    clippy
      .syncOnStartup()
      .then((r) => {
        if (!r.ok) console.warn(`[pocketdesk] clippy: ${r.error || "could not start"}`);
      })
      .catch(() => {});
  const recorder = new Recorder();
  const desktopWatchers = new Set();
  desktop.on("frame", (frame) => {
    for (const w of desktopWatchers) {
      try {
        send(w, { type: "desktop_frame", ...frame });
      } catch {
        /* watcher vanished mid-send */
      }
    }
  });
  // A stream that cannot capture (macOS without Screen Recording) would otherwise just stay black.
  desktop.on("capture_error", (reason) => {
    for (const w of desktopWatchers) {
      try {
        send(w, { type: "desktop_frame_error", reason });
      } catch {
        /* watcher vanished mid-send */
      }
    }
  });
  // A focused window can exclude itself from every capture API (WDA_EXCLUDEFROMCAPTURE), so the
  // picture shows black through no fault of the stream. Name it and point at the alpha handshake.
  desktop.on("capture_blocked", (title) => {
    const notice = title
      ? `"${title}" hides itself from capture (Windows display affinity). RedMode is clearing that flag in its own process.`
      : "";
    for (const w of new Set([...videoWatchers, ...desktopWatchers])) {
      try {
        send(w, { type: "desktop_notice", notice, blocked: title });
      } catch {
        /* watcher vanished mid-send */
      }
    }
  });
  // RedMode clears the flag from inside the window's process; when that fails the hole stays,
  // so the viewer gets the reason instead of a silent blank patch.
  desktop.on("capture_gate", (g) => {
    const notice = `"${g?.title || "a window"}" still hides from capture: ${gateFailureReason(g?.error)}. The mirror shows a hole there.`;
    for (const w of new Set([...videoWatchers, ...desktopWatchers])) {
      try {
        send(w, { type: "desktop_notice", notice, blocked: g?.title || "" });
      } catch {
        /* watcher vanished mid-send */
      }
    }
  });

  // Viewers draw the pointer themselves, in the pixels of the picture they receive.
  // fx/fy (a fraction of what the viewer's picture shows) is exact at any capture size; x/y is for older viewers.
  desktop.on("cursor", (c) => {
    for (const w of new Set([...videoWatchers, ...desktopWatchers])) {
      const video_ = videoWatchers.has(w);
      const s = video_ ? video.scale : desktop.scale;
      const m = video_ ? video.monitor : null;
      const rect = video_ ? video.monitor : desktop.frameRect;
      const f = rect?.w > 0 && rect?.h > 0 ? toFraction(rect, c) : {};
      try {
        send(w, {
          type: "desktop_cursor",
          x: Math.round((c.x - (m?.x || 0)) * s),
          y: Math.round((c.y - (m?.y || 0)) * s),
          ...f,
          shape: c.shape,
          visible: c.visible,
        });
      } catch {
        /* watcher vanished mid-send */
      }
    }
  });

  desktop.on("clipboard", (c) => {
    const { id, ok, seq, ...content } = c;
    // View-only viewers do not get the PC clipboard.
    for (const w of new Set([...videoWatchers, ...desktopWatchers])) {
      if (w._viewOnly) continue;
      try {
        send(w, { type: "clipboard_changed", ...content });
      } catch {
        /* watcher vanished mid-send */
      }
    }
  });

  // Viewers get binary [kind, ...bitstream] messages (0 config, 1 key, 2 delta, 3 audio). A viewer
  // whose socket backs up skips frames until a fresh keyframe, which only a restart produces.
  const video = new DesktopVideo({ native: desktop.macVideo });
  const audio = new DesktopAudio();
  const videoWatchers = new Set();
  let resyncTimer = null;
  let faults = 0; // consecutive restarts that produced no working encoder
  let lastPacketAt = Date.now();
  // Ctrl+Alt+Del, a UAC prompt or the lock screen switch to the secure desktop, which stops ddagrab until
  // the switch ends; keep retrying while anyone watches instead of leaving the picture frozen.
  const resync = (delay = 250) => {
    if (resyncTimer) return;
    resyncTimer = setTimeout(async () => {
      resyncTimer = null;
      if (!videoWatchers.size) {
        faults = 0;
        return;
      }
      lastPacketAt = Date.now(); // a restart in progress is not a stall
      if (await video.restart()) {
        faults = 0;
        return;
      }
      faults++;
      if (faults === 2 && video.monitor && !video.monitor.all) {
        const all = (desktop.monitorList || []).find((m) => m.all);
        if (all) {
          video.monitor = all;
          console.log("[pocketdesk] that screen cannot be grabbed here; falling back to all screens");
          for (const w of videoWatchers) {
            w._needKey = true;
          }
          for (const w of new Set([...videoWatchers, ...desktopWatchers])) {
            try {
              send(w, {
                type: "desktop_notice",
                notice: "That screen could not be captured; switched to all screens.",
                blocked: "",
              });
            } catch {
              /* watcher vanished */
            }
          }
        }
      }
      if (faults === 8) {
        for (const w of videoWatchers) {
          try {
            send(w, {
              type: "desktop_frame_error",
              reason: video.lastError || "screen capture stopped working on the PC",
            });
          } catch {
            /* watcher vanished */
          }
        }
      }
      resync(faults > 2 ? 2000 : 600);
    }, delay);
  };
  // A true exclusive-fullscreen app takes the display away from DWM: Desktop Duplication answers
  // DXGI_ERROR_ACCESS_LOST and GDI comes back black for as long as it holds the screen (Windows' own...
  let exclusive = null; // { title } while such an app is in front
  let exclusiveTimer = null;
  let stallBusy = false;
  let chosenMonitor = null; // the screen the viewers picked, restored after the fallback
  const leaveExclusive = async () => {
    if (!exclusive) return;
    const f = await desktop.fullscreenNow().catch(() => ({ d3d: false }));
    if (f.d3d) return;
    exclusive = null;
    clearInterval(exclusiveTimer);
    exclusiveTimer = null;
    console.log("[pocketdesk] exclusive fullscreen ended; back to the chosen screen");
    if (chosenMonitor) {
      video.monitor = chosenMonitor;
      chosenMonitor = null;
    }
    for (const w of videoWatchers) {
      w._needKey = true;
    }
    if (videoWatchers.size) resync(0);
  };
  const enterExclusive = (title) => {
    if (exclusive) return;
    exclusive = { title: title || "" };
    console.log(
      `[pocketdesk] exclusive fullscreen${title ? ` (${title})` : ""}: the display is not composited, so capture falls back to the rest of the desktop`,
    );
    for (const w of new Set([...videoWatchers, ...desktopWatchers])) {
      try {
        send(w, {
          type: "desktop_notice",
          blocked: title || "",
          notice:
            `${title || "That app"} is in true exclusive fullscreen: Windows gives it the display outside the compositor, ` +
            "so every screen-capture API (Desktop Duplication, GDI, Graphics Capture) reads black, at any privilege level. " +
            "PocketDesk keeps the other screens live and returns to this one when the app leaves fullscreen. " +
            "To mirror the app itself, run it borderless, or restore Windows fullscreen optimizations for it with " +
            "scripts/fullscreen-capture.ps1 -Exe <game.exe>.",
        });
      } catch {
        /* watcher vanished mid-send */
      }
    }
    if (video.monitor && !video.monitor.all) chosenMonitor = video.monitor;
    const all = (desktop.monitorList || []).find((m) => m.all);
    if (chosenMonitor && all) {
      video.monitor = all;
      for (const w of videoWatchers) {
        w._needKey = true;
      }
    }
    if (!exclusiveTimer) {
      exclusiveTimer = setInterval(() => {
        leaveExclusive().catch(() => {});
      }, 2000);
      exclusiveTimer.unref?.();
    }
  };
  // An ffmpeg that is alive but silent (a fullscreen app changing composition, a GPU reset, a display
  // that vanished mid-stream) would leave every viewer on a frozen picture with no error at all.
  const stallTimer = setInterval(async () => {
    if (!videoWatchers.size || !video.running || resyncTimer || stallBusy) return;
    if (Date.now() - lastPacketAt < 6000) return;
    lastPacketAt = Date.now();
    stallBusy = true;
    const f = await desktop.fullscreenNow().catch(() => ({ d3d: false, title: "" }));
    stallBusy = false;
    if (f.d3d) {
      enterExclusive(f.title);
      resync(400);
      return;
    }
    console.log("[pocketdesk] no frames for 6s while watching; restarting the encoder");
    resync(0);
  }, 2000);
  stallTimer.unref?.();
  video.on("packet", ({ kind, data }) => {
    lastPacketAt = Date.now();
    const msg = Buffer.concat([Buffer.from([kind]), data]);
    for (const w of videoWatchers) {
      if (w.readyState !== 1 || stale(w)) continue;
      // iroh viewers get a QUIC stream per GOP and drop a stale GOP themselves;
      // a dropped GOP means the link is below the bitrate, so the stream steps down.
      if (w.sendVideo) {
        if (!w.sendVideo(kind, data)) congested();
        continue;
      }
      if (kind === 0) w._needKey = false;
      if (w._needKey) continue;
      if (w.bufferedAmount > 1_500_000) {
        w._needKey = true;
        resync();
        continue;
      }
      w.send(msg);
    }
  });
  video.on("ended", () => {
    if (videoWatchers.size) resync();
  });
  // A display plugged in, unplugged or rearranged changes the list behind the viewer's back: the phone
  // keeps its stale picker (and the encoder its old output), so a second screen only appeared after...
  let monitorSig = "";
  let monitorTimer = null;
  const monitorRefresh = () => {
    if (monitorTimer) return;
    monitorTimer = setInterval(async () => {
      if (!videoWatchers.size && !desktopWatchers.size) {
        clearInterval(monitorTimer);
        monitorTimer = null;
        monitorSig = "";
        return;
      }
      const r = await desktop.monitors().catch(() => null);
      if (!r?.ok) return;
      const sig = r.monitors
        .map(
          (m) =>
            `${m.output ?? ""}:${m.adapter ?? ""}:${m.x ?? m.left ?? 0},${m.y ?? m.top ?? 0},${m.w}x${m.h}${m.all ? ":all" : ""}`,
        )
        .join("|");
      if (!monitorSig) {
        monitorSig = sig;
        return;
      }
      if (sig === monitorSig) return;
      monitorSig = sig;
      // Stay on the same picture when it still exists (the whole desktop, or that screen), else let the
      // primary start again on its own.
      if (video.monitor) {
        const list = desktop.monitorList || [];
        video.monitor = video.monitor.all
          ? list.find((m) => m.all) || null
          : list[video.monitor.index] || null;
      }
      for (const w of new Set([...videoWatchers, ...desktopWatchers])) {
        try {
          send(w, { type: "desktop_monitors", ...r, current: video.monitor?.index ?? 0 });
        } catch {
          /* gone */
        }
      }
      if (videoWatchers.size) await video.restart().catch(() => null);
    }, 5000);
    monitorTimer.unref?.();
  };
  // PC sound: Windows/Linux encode it separately; macOS's native helper hands it through DesktopVideo.
  const audioListeners = new Set();
  const onAudio = (adts) => {
    const msg = Buffer.concat([Buffer.from([3]), adts]);
    for (const w of new Set([...videoWatchers, ...audioListeners])) {
      if (w.readyState !== 1 || stale(w) || !(w._audio || audioListeners.has(w))) continue;
      if (w.sendAudio) w.sendAudio(adts);
      else if (w.bufferedAmount < 1_000_000) w.send(msg);
    }
  };
  video.on("audio", onAudio);
  audio.on("audio", onAudio);
  /** Turn PC sound on while any viewer wants it, off when none do. macOS folds it into the video restart. */
  function syncAudio() {
    const want = [...videoWatchers].some((w) => w._audio) || audioListeners.size > 0;
    if (process.platform === "darwin") {
      if (want !== video.audio) {
        video.audio = want;
        if (videoWatchers.size) resync();
      }
      return;
    }
    if (want && !audio.running) audio.start();
    else if (!want && audio.running) audio.stop();
  }
  let lastDrop = 0;
  function congested() {
    const now = Date.now();
    if (now - lastDrop < 3000) return; // one step per burst of drops
    lastDrop = now;
    if (video.stepDown()) {
      console.log(`  video     link too slow, preset -> ${video.preset}`);
      video.restart();
    }
  }
  setInterval(() => {
    if (video.running && Date.now() - lastDrop > 30_000 && video.stepUp()) {
      console.log(`  video     link recovered, preset -> ${video.preset}`);
      video.restart();
    }
  }, 10_000).unref();

  // SSH surface: bastion, advanced server and multi-protocol client.
  const SSH_TYPES = new Set(Object.keys(sshHandlers({})));
  let sshPromise = null;
  function loadSsh() {
    if (!sshPromise)
      sshPromise = (async () => {
        const [{ SSHBastion }, { AdvancedSSHServerManager }, { MultiProtocolClient }] = await Promise.all([
          import("./ssh_bastion.js"),
          import("./advanced_ssh_server.js"),
          import("./ssh_vnc_client.js"),
        ]);
        // Bastion (sshportal/bifroest/cardea: jump-host access control).
        const bastion = new SSHBastion();
        for (const evt of [
          "user:registered",
          "host:registered",
          "access:created",
          "session:started",
          "session:ended",
        ]) {
          bastion.on(evt, ({ client, credentials, ...payload }) =>
            broadcast({ type: "bastion_event", bastionEvent: evt.split(":")[1], ...payload }),
          );
        }
        // Advanced SSH server (bifroest/sshwifty: auth + command control).
        const sshSrv = new AdvancedSSHServerManager();
        for (const evt of ["user:registered", "session:created", "command:executed", "session:ended"]) {
          sshSrv.on(evt, ({ client, pty, ...payload }) =>
            broadcast({ type: "sshserver_event", sshEvent: evt.split(":")[1], ...payload }),
          );
        }
        // Multi-protocol client (haven-ssh-client: profiles, host-key TOFU, keys).
        const mpc = new MultiProtocolClient();
        for (const evt of [
          "ssh:connected",
          "ssh:disconnected",
          "terminal:opened",
          "vnc:connected",
          "vnc:disconnected",
          "sftp:connected",
          "sftp:readdir",
          "sftp:upload",
          "sftp:download",
          "hostkey:new",
          "hostkey:changed",
        ]) {
          mpc.on(evt, (payload) =>
            broadcast({ type: "mproto_event", mprotoEvent: evt.split(":")[1], ...payload }),
          );
        }
        process.on("exit", () => {
          mpc.dispose();
          sshSrv.stop();
          bastion.stop();
        });
        console.log("  ssh loaded on first use");
        return { bastion, sshSrv, mpc, handlers: sshHandlers({ ...ctx, bastion, sshSrv, mpc }) };
      })();
    return sshPromise;
  }

  // ── Run scheduler (codeman/codex-bee/kagora: auto-continue loops) ────────
  scheduler.init(async ({ job }) => {
    const c = job.chatId === "newest" ? chat.get(chat.summary().at(-1)?.id) : chat.get(job.chatId);
    if (c && String(job.text || "").trim()) {
      if (chat.sendUserMessage(c, String(job.text))) return;
      broadcast({ type: "schedule_fired", jobId: job.id, note: "chat is busy; will retry" });
      return false;
    }
    broadcast({ type: "schedule_fired", jobId: job.id, note: "no live chat for job" });
  });
  // ── Approval auto-deny (cc-pocket: unattended agents never stall) ────────
  approvalGuard.onAutoDenyCallback(({ chatId }) => {
    const c = chat.get(chatId);
    if (c) chat.cancel(c);
    broadcast({ type: "approval_auto_denied", chatId });
  });
  // Release held resources on shutdown: keep-awake helper and
  // activity sweep. Runs on graceful shutdown AND process.exit paths.
  process.on("exit", () => {
    power.dispose();
    activity.stop();
    video.stop();
    audio.stop();
    scheduler.stop();
    desktop.dispose();
    clippy.dispose();
    recorder.dispose();
    timeline.flush();
    devices.persist();
  });

  sessions.sessionEvents.on("create", (s) => {
    recorder.terminalStarted(s);
    plugins.callHook("onSessionCreated", { id: s.id });
  });
  sessions.sessionEvents.on("resize", ({ id, cols, rows }) => recorder.terminalResized(id, cols, rows));
  sessions.sessionEvents.on("exit", ({ id }) => {
    recorder.terminalEnded(id);
    plugins.callHook("onSessionExit", { id });
  });
  sessions.sessionEvents.on("output", ({ id, text }) => {
    recorder.terminalOutput(id, text);
    activity.feed(id, text);
  });
  sessions.sessionEvents.on("exit", ({ id }) => activity.markChat(id, "idle")); // terminal exit = done
  sessions.sessionEvents.on("gone", ({ id }) => activity.forget(id));
  chat.chatEvents.on("state", ({ id, state }) => activity.markChat(id, state));
  // Sessions refresh on every chat-state transition (c9watch attention-first
  // list must reorder the moment an agent gets stuck, not only on create/close).
  chat.chatEvents.on("state", () => broadcast({ type: "sessions", items: allSessions() }));
  // Approval auto-deny countdown (cc-pocket): waiting starts the clock.
  chat.chatEvents.on("state", ({ id, state }) => {
    if (state === "waiting") approvalGuard.markWaiting(id);
    else approvalGuard.clearWaiting(id);
  });
  // Derived todos (c9watch/claude-threads): scan the finished turn's last
  // assistant message for markdown checkboxes and push the board.
  chat.chatEvents.on("state", ({ id, state }) => {
    if (state !== "idle" && state !== "error") return;
    const c = chat.get(id);
    if (!c) return;
    const items = agentTodos.observeTurnEnd(id, c.transcript);
    if (items) broadcast({ type: "todos_updated", id, items, derived: true });
  });
  // Queued follow-ups: when a turn finishes, send the next queued prompt so the phone can walk away.
  // Broadcast after every change, or clients show a stale queue strip.
  chat.chatEvents.on("state", ({ id, state }) => {
    if (state !== "idle") return;
    const next = promptQueue.dequeue(id);
    if (!next) return;
    const c = chat.get(id);
    if (c) chat.sendUserMessage(c, next.text);
    broadcast({ type: "prompt_queue", id, items: promptQueue.list(id) });
  });
  // Usage stats (c9watch/flue/orca: cost + token dashboard).
  chat.chatEvents.on("usage", ({ id, usage: u, cost }) => {
    statsUsage.record(id, { ...u, total_cost_usd: cost });
    broadcast({ type: "usage_updated", id, totals: statsUsage.get(id) });
  });

  const ctx = {
    send,
    broadcast,
    allSessions,
    plugins,
    power,
    desktop,
    clippy,
    desktopWatchers,
    video,
    videoWatchers,
    recorder,
    access,
    streamParser,
    monitorRefresh,
    activity,
    tls,
    syncAudio,
    audioListeners,
    clients: () => wss.clients,
    iroh: () => irohEp,
    port,
    usbPort: useTls ? usbPort : 0,
  };
  const handlers = withSources(
    {
      ...agentsHandlers(ctx),
      ...filesHandlers(ctx),
      ...remoteHandlers(ctx),
      ...systemHandlers(ctx),
      ...phoneHandlers(ctx),
      ...phoneAdbHandlers(ctx),
      ...phoneSyncHandlers(ctx),
      ...pcPadHandlers(ctx),
      ...displayHandlers(ctx),
      ...computersHandlers(ctx),
      ...kvmHandlers(ctx),
    },
    ctx,
  );
  // The explicit restart: the only caller of sessions.resume(). A live session, an unknown id or
  // one past the queue TTL is refused with a reason, never respawned implicitly.
  handlers.session_resume = async (ws, msg) => {
    const id = String(msg.id ?? "");
    const why = sessions.resumeState(id);
    if (why !== "ready")
      return send(ws, {
        type: "error",
        code: `session_${why}`,
        id,
        message: `session_resume: ${why}: ${id}`,
      });
    if (!sessions.resume(id, broadcast, ws))
      return send(ws, {
        type: "error",
        code: "session_failed",
        id,
        message: `session_resume: failed: ${id}`,
      });
    sessionStore.setStatus(id, "working");
    broadcast({ type: "sessions", items: allSessions() });
  };
  // Every real handler catches its own errors, so the global catch above is only reachable from a
  // handler that throws on purpose; this is that handler, off unless the test env asks for it.
  if (process.env.RH_TEST_THROW === "1")
    handlers.__throw = async (_ws, msg) => {
      throw new Error(String(msg?.message ?? "test throw"));
    };
  // The phone's storage as a drive in File Explorer: requests go through the same handlers the Phone files page uses.
  const dav = new PhoneDav(
    (msg) =>
      new Promise((resolve) => {
        const shim = {
          readyState: 1,
          _clientId: `dav-${msg.key || "r"}`,
          _authed: true,
          send: (s) => {
            clearTimeout(t);
            resolve(JSON.parse(s));
          },
        };
        const t = setTimeout(() => resolve({ error: "the phone did not answer" }), 60_000);
        const viaAdb = adbBridge.ready();
        handlers[viaAdb ? "adb_fs" : "phone_fs"](shim, { ...msg, rid: 1 });
      }),
    Number(process.env.RH_DAV_PORT) || port + 20,
  );
  let davDrive = null;
  handlers.phone_drive = async (ws, msg) => {
    if (!ws._loopback)
      return send(ws, { type: "phone_drive", ok: false, error: "open this page on the PC itself" });
    if (process.platform !== "win32")
      return send(ws, { type: "phone_drive", ok: false, error: "Windows only" });
    try {
      if (msg.on === false) {
        if (davDrive) await dav.unmapDrive(davDrive);
        davDrive = null;
        dav.stop();
        return send(ws, { type: "phone_drive", ok: true, drive: null });
      }
      if (!davDrive) {
        await dav.start();
        const r = await dav.mapDrive();
        if (!r.ok)
          return send(ws, {
            type: "phone_drive",
            ok: false,
            error: `${r.error}. The WebClient service must be running (services.msc).`,
            url: dav.unc,
          });
        davDrive = r.drive;
      }
      if (msg.open !== false)
        spawn("explorer.exe", [`${davDrive}\\`], { detached: true, stdio: "ignore" })
          .on("error", () => {})
          .unref();
      send(ws, { type: "phone_drive", ok: true, drive: davDrive, url: dav.unc });
    } catch (e) {
      send(ws, { type: "phone_drive", ok: false, error: e.message });
    }
  };
  // The link another PC adds this one with; it carries the pairing token, so only this machine's page gets it.
  handlers.pc_pairing_link = async (ws) =>
    send(
      ws,
      ws._loopback && pairLink
        ? { type: "pc_pairing_link", link: pairLink }
        : { type: "pc_error", message: "open this page on the PC itself to copy its link" },
    );

  // Roadmap 2.1: without TLS the hello (the pairing token) would cross the LAN in cleartext, so a
  // plaintext daemon answers this machine only.
  transport.listen(() => {
    const scheme = useTls ? "wss" : "ws";
    let fp = "";
    if (useTls) {
      fp = new crypto.X509Certificate(fs.readFileSync(tls.cert)).fingerprint256;
    }
    buildPair(useTls, fp);
    console.log("");
    console.log("  PocketDesk daemon");
    console.log(`  local     http${useTls ? "s" : ""}://localhost:${port}`);
    console.log(`  websocket ${scheme}://<this-pc>:${port}/ws`);
    // Only to an interactive console: the tray and service capture stdout into log files.
    if (process.env.NODE_ENV !== "production" && process.stdout.isTTY) {
      console.log(`  token     ${token}`);
    }
    if (useTls) {
      console.log(`  tls       enabled, cert fingerprint ${fp}`);
    } else {
      console.warn("  tls       OFF: only connections from this machine are accepted (phones need wss)");
    }
    const hubUrl = `http${useTls ? "s" : ""}://localhost:${port}/`;
    console.log(
      process.stdout.isTTY
        ? `  hub       ${hubUrl}#go=thispc&t=${token}  (open on THIS PC: QR, security, devices)`
        : `  hub       ${hubUrl}  (This PC page on the PC itself; token in config.json)`,
    );
    console.log(`  config    ${configPath}`);
    console.log("");
    // iroh sockets join wss.clients so broadcast and revoke reach them like /ws sockets.
    if (irohCfg?.enabled) {
      startIroh({
        dir: configDir,
        relays: irohCfg.relays,
        onConnection(sock, remoteId) {
          sock._irohId = remoteId;
          // Hole punching settles within seconds; report where it landed.
          setTimeout(() => {
            const p = sock.readyState === 1 && sock.conn.paths().find((x) => x.isSelected);
            if (p)
              console.log(
                `  iroh      ${remoteId.slice(0, 8)} ${p.isRelay ? "relayed" : "direct"}, rtt ${p.rttMs} ms`,
              );
          }, 8000).unref();
          wss.clients.add(sock);
          sock.once("close", () => wss.clients.delete(sock));
          wss.emit("connection", sock, { socket: { remoteAddress: `iroh:${remoteId}` } });
        },
      })
        .then((ep) => {
          if (!ep) return console.log("  iroh      unavailable (optional @number0/iroh not installed)");
          irohEp = ep;
          irohTicket = ep.ticket();
          buildPair(useTls);
          console.log(`  iroh      ${ep.id}`);
        })
        .catch((e) => console.log(`  iroh      failed to start: ${e?.message || e}`));
    }
    sessionStore.init();
    cliServer.start(() => token, { broadcast, allSessions, pairLink: () => pairLink });
    proposals.init(broadcast);
    // The health probe normally kicks this off first; the timer is the fallback for a daemon
    // nobody probes (tests that wait on the "registry scanned" banner).
    setTimeout(bootstrap, 250).unref();
  });
}
