// SPDX-License-Identifier: GPL-3.0-or-later
// The PC drives the phone over adb: its screen with real touch, mouse, keys and sound, any app in
// a window of its own on a virtual display, its cameras, clipboard and files. scrcpy-server runs on
// the phone as the shell user once wireless debugging (or a USB cable) is set up; no root, no
// accessibility service. Design follows TwinDesk's phone bridge (GPL-3.0).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { ensureTools, findAdb, serverPath } from "../phone_adb/tools.js";
import { Adb } from "../phone_adb/adb.js";
import { startAdbQr } from "../phone_adb/adbqr.js";
import { Session, ACTION, TYPE } from "../phone_adb/scrcpy.js";
import { KeyState, ANDROID, VK_CODE, MOD_CODE } from "../phone_adb/android_keys.js";
import * as timeline from "../timeline.js";
import { Webcam } from "../webcam.js";

// Binary to the viewer: [kind, view id, flags, pts f64 (µs), ...data]; kinds sit apart from the
// PC desktop's 0-3 and the phone app's 16-30 on the same socket.
export const BIN_VIDEO = 0x40;
export const BIN_AUDIO = 0x41;
const HEAD = 11;
const MAX_VIEWS = 8;
const BEHIND = 2_000_000;
// scrcpy's UHID gamepad (app/src/hid/hid_gamepad.c, Apache-2.0): Android takes it for an Xbox 360 pad.
const PAD_DESC = Buffer.from([
  0x05, 0x01, 0x09, 0x05, 0xa1, 0x01, 0xa1, 0x00, 0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x09, 0x33, 0x09, 0x34,
  0x15, 0x00, 0x27, 0xff, 0xff, 0x00, 0x00, 0x75, 0x10, 0x95, 0x04, 0x81, 0x02, 0x05, 0x01, 0x09, 0x32, 0x09,
  0x35, 0x15, 0x00, 0x26, 0xff, 0x7f, 0x75, 0x10, 0x95, 0x02, 0x81, 0x02, 0x05, 0x09, 0x19, 0x01, 0x29, 0x10,
  0x15, 0x00, 0x25, 0x01, 0x95, 0x10, 0x75, 0x01, 0x81, 0x02, 0x05, 0x01, 0x09, 0x39, 0x15, 0x01, 0x25, 0x08,
  0x75, 0x04, 0x95, 0x01, 0x81, 0x42, 0xc0, 0xc0,
]);
// W3C standard gamepad button index -> report bit: A B X Y LB RB, Back Start, L3 R3, Guide.
const PAD_BITS = {
  0: 0x0001,
  1: 0x0002,
  2: 0x0008,
  3: 0x0010,
  4: 0x0040,
  5: 0x0080,
  8: 0x0400,
  9: 0x0800,
  10: 0x2000,
  11: 0x4000,
  16: 0x1000,
};

/** One 15-byte report from a browser Gamepad's buttons (values 0-1) and axes (-1 to 1). */
export function padReport(buttons = [], axes = []) {
  const r = Buffer.alloc(15);
  const axis = (v) => Math.max(0, Math.min(65535, Math.round((Number(v) || 0) * 32767) + 32768));
  const trig = (v) => Math.max(0, Math.min(32767, Math.round((Number(v) || 0) * 32767)));
  r.writeUInt16LE(axis(axes[0]), 0);
  r.writeUInt16LE(axis(axes[1]), 2);
  r.writeUInt16LE(axis(axes[2]), 4);
  r.writeUInt16LE(axis(axes[3]), 6);
  r.writeUInt16LE(trig(buttons[6]), 8);
  r.writeUInt16LE(trig(buttons[7]), 10);
  let bits = 0;
  for (const [i, bit] of Object.entries(PAD_BITS)) if (Number(buttons[i]) > 0.5) bits |= bit;
  r.writeUInt16LE(bits, 12);
  const [u, d, l, rt] = [12, 13, 14, 15].map((i) => Number(buttons[i]) > 0.5);
  r[14] = u ? (l ? 8 : rt ? 2 : 1) : d ? (l ? 6 : rt ? 4 : 5) : l ? 7 : rt ? 3 : 0;
  return r;
}

/** Windows Firewall and network profile as they bear on phones reaching this PC (port: the daemon's). */
async function netState(runOut, port) {
  const ps = `$p='${Number(port) || 8765}'; $open=$false; $mdns=$false
$active = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue)
$fwOff = @(Get-NetFirewallProfile -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq $false }).Name
if ($active | Where-Object { $fwOff -contains ([string]$_.NetworkCategory -replace 'DomainAuthenticated','Domain') }) { $open=$true; $mdns=$true }
$allow = { param($r) $r.Enabled -eq 'True' -and $r.Direction -eq 'Inbound' -and $r.Action -eq 'Allow' }
foreach ($f in @(Get-NetFirewallPortFilter -All -ErrorAction SilentlyContinue | Where-Object { ($_.Protocol -eq 'TCP' -and @($_.LocalPort) -contains $p) -or ($_.Protocol -eq 'UDP' -and @($_.LocalPort) -contains '5353') })) {
  $r = $f | Get-NetFirewallRule; if (& $allow $r) { if ($f.Protocol -eq 'TCP') { $open=$true } else { $mdns=$true } } }
foreach ($f in @(Get-NetFirewallApplicationFilter -All -ErrorAction SilentlyContinue | Where-Object { $_.Program -like '*\\node.exe' })) {
  $r = $f | Get-NetFirewallRule; if (& $allow $r) { $open=$true } }
$addr = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '169.254.*' -and $_.IPAddress -ne '127.0.0.1' } | ForEach-Object IPAddress) -join ', '
@{ portOpen=$open; mdnsOpen=$mdns; public=(($active | Where-Object NetworkCategory -eq 'Public' | ForEach-Object Name) -join ', '); names=(($active | ForEach-Object Name) -join ', '); addresses=$addr } | ConvertTo-Json -Compress`;
  try {
    return JSON.parse(
      await runOut("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(ps, "utf16le").toString("base64"),
      ]),
    );
  } catch {
    return { portOpen: true, mdnsOpen: true, public: "", names: "", addresses: "" };
  }
}

const CHATS = new Set([
  "com.whatsapp",
  "com.whatsapp.w4b",
  "com.instagram.android",
  "org.telegram.messenger",
  "org.telegram.messenger.web",
  "org.thoughtcrime.securesms",
]);

const st = { adb: null, serial: null, error: "", qr: null, apps: new Map(), clip: null, views: new Map() };
let nextView = 1;
const webcam = new Webcam();
let lastUploadPrune = 0;
const uploadTemp = (kind, clientId, key) => {
  if (Date.now() - lastUploadPrune > 3600_000) {
    lastUploadPrune = Date.now();
    try {
      for (const f of fs.readdirSync(os.tmpdir())) {
        if (!/^pocketdesk-(afs|push)-/.test(f)) continue;
        const p = path.join(os.tmpdir(), f);
        try {
          if (Date.now() - fs.statSync(p).mtimeMs > 3600_000) fs.rmSync(p, { force: true });
        } catch {}
      }
    } catch {}
  }
  const id = crypto
    .createHash("sha256")
    .update(`${kind}|${clientId || ""}|${key}`)
    .digest("hex")
    .slice(0, 24);
  return path.join(os.tmpdir(), `pocketdesk-${kind}-${id}`);
};
/** For clipboard sync: whether a phone is set up, and its clipboard both ways. */
export const bridge = {
  ready: () => !!st.serial,
  setClipboard: null,
  onPhoneClip: null,
  phones: null,
  openFeed: null,
  feedInput: null,
  closeFeed: null,
};

function packet(kind, id, flags, pts, data) {
  const b = Buffer.allocUnsafe(HEAD + data.length);
  b[0] = kind;
  b[1] = id;
  b[2] = flags;
  b.writeDoubleBE(pts || 0, 3);
  data.copy(b, HEAD);
  return b;
}

export default function phoneAdbHandlers(ctx) {
  const { send, clients = () => [] } = ctx;
  const controlAllowed = () => ctx.access?.controlAllowed !== false;
  const canControl = (ws) => controlAllowed() && !ws?._viewOnly && !ws?._viewOnlyForced;
  const blocked = (ws, op) => {
    err(ws, op, new Error(!controlAllowed() ? "control is paused on the PC" : "view only"));
    return false;
  };
  const viewers = () => [...clients()].filter((w) => w._authed && !w._android && w.readyState === 1);
  const phoneClip = (text) => {
    for (const w of viewers()) send(w, { type: "adb_clipboard", text });
    bridge.onPhoneClip?.(text);
  };
  bridge.setClipboard = async (text) => (await control()).setClipboard(text, false);
  // A live control session is what streams the phone's clipboard changes here.
  bridge.keep = async () => {
    if (st.serial) await control();
  };
  // Feeds: a phone's screen for any desktop viewer (the phone app, another PC), in desktop framing.
  bridge.phones = async () =>
    st.adb || findAdb() ? (await devices().catch(() => [])).filter((d) => d.state === "device") : [];
  bridge.openFeed = async (ws, serial, m = {}) => {
    if (!(await bridge.phones()).some((d) => d.serial === serial))
      throw new Error("that phone is not connected to this PC");
    return open(ws, {
      kind: "screen",
      serial,
      feed: true,
      codec: "h264",
      maxSize: Math.max(240, Math.min(3840, Number(m.maxSize) || 1920)),
      mbps: 8,
    });
  };
  bridge.closeFeed = (v) => close(v);
  /** A file or folder on this PC into the phone's Downloads, over phone control. */
  bridge.pushFile = async (local) => {
    const name = path.basename(local).replace(/[\\/:*?"<>|']/g, "_");
    const remote = `/sdcard/Download/${name}`;
    const r = await (await adb()).push(needSerial(), local, remote);
    if (r.code !== 0) throw new Error(r.err.trim() || r.out.trim() || "push failed");
    await (
      await adb()
    )
      .shell(
        st.serial,
        `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d 'file://${remote}'`,
        { timeout: 8000 },
      )
      .catch(() => {});
    timeline.add("file", name, "Sent to the phone's Downloads");
  };
  bridge.feedInput = (v, type, m) => feedInput(v, type, m);

  async function adb() {
    if (st.adb) return st.adb;
    const { adb: bin, server } = await ensureTools();
    st.adb = new Adb(bin, server);
    return st.adb;
  }

  /** Devices adb sees, after trying every wireless-debugging phone this PC has paired before. */
  async function devices({ reconnect = false } = {}) {
    const a = await adb();
    let list = await a.devices();
    if (reconnect && !list.some((d) => d.state === "device")) {
      for (const s of (await a.mdns()).filter((x) => x.type === "connect"))
        await a.connect(s.address, s.port);
      list = await a.devices();
    }
    const ready = list.filter((d) => d.state === "device");
    if (!ready.some((d) => d.serial === st.serial))
      st.serial = ready.find((d) => !d.wireless)?.serial || ready[0]?.serial || null;
    return list;
  }

  async function state(reconnect) {
    const toolsReady = !!findAdb() && fs.existsSync(serverPath());
    let list = [];
    if (toolsReady || st.adb) {
      try {
        list = await devices({ reconnect });
        st.error = "";
      } catch (e) {
        st.error = e.message;
      }
    }
    const cur = list.find((d) => d.serial === st.serial);
    return {
      type: "adb_state",
      toolsReady,
      error: st.error,
      devices: list,
      serial: st.serial,
      via: cur ? (cur.wireless ? "wifi" : "usb") : null,
      model: cur?.model || null,
      pairing: !!st.qr,
      views: [...st.views.values()].map(viewInfo),
    };
  }

  const viewInfo = (v) => ({
    id: v.id,
    kind: v.kind,
    pkg: v.pkg || null,
    label: v.label,
    w: v.size?.width || 0,
    h: v.size?.height || 0,
    codec: v.session?.videoCodec || null,
    error: v.error || "",
  });
  const tellAll = async () => {
    const s = await state(false);
    for (const w of viewers()) send(w, s);
  };

  const releasePads = (ws) => {
    if (!ws._adbPads) return;
    for (const [s, ids] of ws._adbPads) {
      for (const id of ids) {
        const other = [...clients()].some((w) => w !== ws && w._adbPads?.get(s)?.has(id));
        if (!other) {
          s._pads?.delete(id);
          try {
            s.uhidDestroy(id);
          } catch {}
        }
      }
    }
    ws._adbPads.clear();
  };
  const cleanupSocket = (ws) => {
    for (const x of [...st.views.values()]) if (x.owner === ws) close(x);
    releasePads(ws);
    try {
      if (ws._adbKeys?.held.size) {
        const live =
          (st.clip && !st.clip.closed && st.clip) ||
          [...st.views.values()].map((v) => v.session).find((s) => s && !s.closed && s.control);
        if (live)
          for (const code of [...ws._adbKeys.held]) {
            const e = ws._adbKeys.event(code, false);
            if (e) live.key(ACTION.UP, e.keycode, e.meta, 0);
          }
        ws._adbKeys.clear();
      }
    } catch {}
  };
  const hookSocket = (ws) => {
    if (ws._adbHooked) return;
    ws._adbHooked = true;
    ws.once?.("close", () => cleanupSocket(ws));
  };

  function needSerial() {
    if (!st.serial) throw new Error("no phone: set up wireless debugging or plug in a USB cable");
    return st.serial;
  }

  async function open(ws, m) {
    const serial = m.serial || needSerial();
    if (st.views.size >= MAX_VIEWS) throw new Error(`at most ${MAX_VIEWS} phone windows`);
    const kind = ["screen", "app", "camera", "sound", "mic"].includes(m.kind) ? m.kind : "screen";
    if (kind === "app" && !/^[\w.]+$/.test(String(m.pkg || "")))
      throw new Error("app: package name required");
    const reuse = m.feed
      ? null
      : [...st.views.values()].find(
          (v) =>
            v.owner === ws && v.serial === serial && v.kind === kind && (kind !== "app" || v.pkg === m.pkg),
        );
    if (reuse && kind !== "camera") {
      send(ws, { type: "adb_view", ...viewInfo(reuse) });
      reuse.session?.simple(TYPE.RESET_VIDEO);
      return;
    }
    const rmControl = canControl(ws);
    const codec = ["h264", "h265", "av1"].includes(m.codec) ? m.codec : "h264";
    const base = {
      video: kind !== "sound",
      control: kind !== "sound" && rmControl,
      maxFps: Math.max(1, Math.min(120, Number(m.fps) || 60)),
      videoBitRate: Math.max(1, Math.min(40, Number(m.mbps) || 8)) * 1e6,
      videoCodec: codec,
    };
    let opts;
    if (kind === "screen")
      opts = {
        ...base,
        audio: !!m.audio,
        maxSize: (() => {
          const n = Number(m.maxSize) | 0;
          return n > 0 ? Math.max(240, Math.min(3840, n)) : 0;
        })(),
        stayAwake: true,
        clipboardAutosync: rmControl,
      };
    else if (kind === "sound") opts = { video: false, control: false, audio: true };
    // The phone's microphone (Android 11+): heard here, and recorded from the window.
    else if (kind === "mic") opts = { video: false, control: false, audio: true, audioSource: "mic" };
    else if (kind === "camera") {
      opts = {
        ...base,
        audio: false,
        videoSource: "camera",
        cameraFacing: m.facing === "front" ? "front" : "back",
        cameraFps: 30,
        maxSize: 1920,
      };
      if (/^\d{2,5}x\d{2,5}$/.test(String(m.size || ""))) opts.cameraSize = m.size;
    } else {
      const w = Math.max(240, Math.min(3840, Number(m.w) | 0 || 824)),
        h = Math.max(240, Math.min(3840, Number(m.h) | 0 || 1720));
      const dpi = Math.max(120, Math.min(640, Number(m.dpi) | 0 || 320));
      opts = { ...base, audio: false, flex: true, newDisplay: `${w & ~1}x${h & ~1}/${dpi}` };
    }
    let id;
    do id = (nextView++ % 250) + 1;
    while (st.views.has(id));
    const v = {
      id,
      kind,
      feed: !!m.feed,
      serial,
      pkg: kind === "app" ? m.pkg : null,
      label: String(m.label || m.pkg || kind).slice(0, 80),
      owner: ws,
      keys: new KeyState(),
      size: null,
      needKey: true,
      screenOff: false,
      torch: false,
      facing: opts.cameraFacing,
    };
    hookSocket(ws);
    st.views.set(id, v);
    if (!v.feed) send(ws, { type: "adb_view", ...viewInfo(v) });
    try {
      await start(v, serial, opts);
    } catch (e) {
      v.error = e.message;
      if (v.session) {
        const s = v.session;
        v.session = null;
        try {
          if (!s.closed) s.stop();
        } catch {}
      }
      st.views.delete(id);
      if (v.feed) throw e;
      send(ws, { type: "adb_view_closed", id, why: e.message });
    }
    return v;
  }

  async function start(v, serial, opts) {
    const a = await adb();
    const ws = v.owner;
    const openSocket = ws.readyState === undefined || ws.readyState === 1;
    if (st.views.get(v.id) !== v || !openSocket) return;
    const s = new Session(a, serial, opts);
    v.session = s;
    s.on("size", (size) => {
      v.size = size;
      if (!v.feed) send(ws, { type: "adb_view", ...viewInfo(v) });
    });
    s.on("video", (p) => {
      if (ws.readyState !== 1) return;
      if (p.config) v.needKey = true;
      else if (p.key) v.needKey = false;
      else if (v.needKey) return;
      // A viewer that fell behind skips to a fresh keyframe rather than smearing.
      if (!p.config && ws.bufferedAmount > BEHIND) {
        v.needKey = true;
        s.simple(TYPE.RESET_VIDEO);
        return;
      }
      // A feed speaks the desktop stream's framing (0 config, 1 key, 2 delta), for any desktop viewer.
      if (v.feed) ws.send(Buffer.concat([Buffer.from([p.config ? 0 : p.key ? 1 : 2]), p.data]));
      else ws.send(packet(BIN_VIDEO, v.id, (p.config ? 1 : 0) | (p.key ? 2 : 0), p.pts, p.data));
    });
    s.on("audioCodec", (c) =>
      send(ws, {
        type: "adb_audio",
        id: v.id,
        codec: c === 0x6f707573 ? "opus" : c === 0x00726177 ? "raw" : c <= 1 ? null : "other",
      }),
    );
    s.on("audio", (p) => {
      if (ws.readyState === 1 && ws.bufferedAmount < BEHIND)
        ws.send(packet(BIN_AUDIO, v.id, p.config ? 1 : 0, p.pts, p.data));
    });
    s.on("clipboard", phoneClip);
    s.on("closed", (why) => {
      if (v.session !== s) return;
      st.views.delete(v.id);
      if (v.feed) send(ws, { type: "desktop_stopped", source: `adb:${v.serial}`, why });
      else send(ws, { type: "adb_view_closed", id: v.id, why });
    });
    await s.start();
    if (v.pkg) setTimeout(() => s.startApp(v.pkg), 300);
  }

  function close(v) {
    st.views.delete(v.id);
    const s = v.session;
    v.session = null;
    if (s && !s.closed) {
      if (v.screenOff)
        try {
          s.setDisplayPower(true);
        } catch {}
      s.stop();
    }
  }

  /** One control session for input with no window: typing on the phone, clipboard. */
  let clipStarting = null;
  async function control() {
    const live = [...st.views.values()].find(
      (v) => v.session && !v.session.closed && v.session.control && v.kind === "screen",
    );
    if (live) return live.session;
    if (st.clip && !st.clip.closed) return st.clip;
    if (clipStarting) return clipStarting;
    clipStarting = (async () => {
      const s = new Session(await adb(), needSerial(), {
        video: false,
        audio: false,
        control: true,
        clipboardAutosync: true,
      });
      s.on("clipboard", phoneClip);
      s.on("closed", () => {
        if (st.clip === s) st.clip = null;
      });
      try {
        await s.start();
        st.clip = s;
        return s;
      } catch (e) {
        try {
          s.stop();
        } catch {}
        throw e;
      } finally {
        clipStarting = null;
      }
    })();
    return clipStarting;
  }

  function input(v, m) {
    const s = v.session;
    if (!s || s.closed) return;
    const num = (x) => (Number.isFinite(x) ? x : 0);
    const size = v.size;
    if (v.kind === "camera") {
      if (m.t !== "camera") return;
      if (m.what === "torch") {
        v.torch = !v.torch;
        s.setTorch(v.torch);
      } else if (m.what === "zoomIn") s.zoomIn();
      else if (m.what === "zoomOut") s.zoomOut();
      return;
    }
    switch (m.t) {
      case "touch":
        if (!size) return;
        s.touch(
          m.action | 0,
          Math.max(-3, Math.min(9, m.pointer | 0)),
          num(m.x),
          num(m.y),
          size.width,
          size.height,
          m.action === ACTION.UP ? 0 : 1,
          m.actionButton | 0,
          m.buttons | 0,
        );
        break;
      case "scroll":
        if (size) s.scroll(num(m.x), num(m.y), size.width, size.height, num(m.hs), num(m.vs), 0);
        break;
      case "key": {
        if (typeof m.code !== "string") return;
        // Enter sends in chat apps; Shift+Enter is a new line there.
        if (
          (m.code === "Enter" || m.code === "NumpadEnter") &&
          m.down &&
          m.enterSends !== false &&
          CHATS.has(v.pkg)
        ) {
          if (v.keys.held.has("ShiftLeft") || v.keys.held.has("ShiftRight")) {
            s.text("\n");
            return;
          }
        }
        const e = v.keys.event(m.code, !!m.down);
        if (e) s.key(m.down ? ACTION.DOWN : ACTION.UP, e.keycode, e.meta, m.repeat ? 1 : 0);
        break;
      }
      case "text":
        if (typeof m.text === "string" && m.text) s.text(m.text.slice(0, 300));
        break;
      case "nav": {
        const k = {
          home: ANDROID.HOME,
          recents: ANDROID.APP_SWITCH,
          power: ANDROID.POWER,
          volumeUp: ANDROID.VOLUME_UP,
          volumeDown: ANDROID.VOLUME_DOWN,
          mute: ANDROID.VOLUME_MUTE,
          menu: ANDROID.MENU,
          allApps: ANDROID.ALL_APPS,
        }[m.key];
        if (m.key === "back") {
          s.backOrScreenOn(ACTION.DOWN);
          s.backOrScreenOn(ACTION.UP);
        } else if (k) s.tap(k);
        else if (m.key === "notifications") s.simple(TYPE.EXPAND_NOTIFICATIONS);
        else if (m.key === "settings") s.simple(TYPE.EXPAND_SETTINGS);
        else if (m.key === "collapse") s.simple(TYPE.COLLAPSE_PANELS);
        else if (m.key === "rotate") s.simple(TYPE.ROTATE);
        else if (m.key === "screenPower" && v.kind === "screen") {
          v.screenOff = !v.screenOff;
          s.setDisplayPower(!v.screenOff);
          send(v.owner, { type: "adb_view_opts", id: v.id, screenOff: v.screenOff });
        }
        break;
      }
      case "resetVideo":
        s.simple(TYPE.RESET_VIDEO);
        break;
      case "resize":
        if (v.kind === "app") s.resizeDisplay(num(m.w), num(m.h));
        break;
      case "paste":
        if (typeof m.text === "string") s.setClipboard(m.text, true);
        break;
    }
  }

  /** desktop_mouse/desktop_key/desktop_type, as any desktop viewer sends them, on a phone feed. */
  function feedInput(v, type, m) {
    const size = v.size;
    if (!size) return;
    const at = () => {
      if (
        m.fx != null &&
        m.fx !== "" &&
        m.fy != null &&
        m.fy !== "" &&
        Number.isFinite(Number(m.fx)) &&
        Number.isFinite(Number(m.fy))
      )
        v.at = {
          x: Math.max(0, Math.min(1, m.fx)) * size.width,
          y: Math.max(0, Math.min(1, m.fy)) * size.height,
        };
      return v.at || { x: size.width / 2, y: size.height / 2 };
    };
    if (type === "desktop_type") return input(v, { t: "text", text: String(m.text ?? "") });
    // A phone's own buttons, from a viewer that knows it is showing a phone.
    if (type === "desktop_nav") return input(v, { t: "nav", key: String(m.key) });
    if (type === "desktop_key") {
      const code = VK_CODE[Number(m.key)];
      if (!code) return;
      const mods = (Array.isArray(m.modifiers) ? m.modifiers : []).map((x) => MOD_CODE[x]).filter(Boolean);
      const key = (c, down) => input(v, { t: "key", code: c, down, enterSends: false });
      if (m.press) return key(code, m.press === "down");
      mods.forEach((c) => key(c, true));
      key(code, true);
      key(code, false);
      mods.reverse().forEach((c) => key(c, false));
      return;
    }
    if (m.wheel != null || m.hwheel != null) {
      const p = at();
      return input(v, {
        t: "scroll",
        x: p.x,
        y: p.y,
        vs: Math.max(-16, Math.min(16, (Number(m.wheel) || 0) / 120)),
        hs: Math.max(-16, Math.min(16, -(Number(m.hwheel) || 0) / 120)),
      });
    }
    const p = at();
    const button = m.button || m.click;
    // On a phone the right button is Back and the middle one Home, as in scrcpy.
    if ((m.press === "down" || m.click) && button === "right") return input(v, { t: "nav", key: "back" });
    if ((m.press === "down" || m.click) && button === "middle") return input(v, { t: "nav", key: "home" });
    if (button === "right" || button === "middle") return;
    const touch = (action) => input(v, { t: "touch", action, pointer: -2, x: p.x, y: p.y });
    if (m.click === "long") {
      touch(ACTION.DOWN);
      setTimeout(() => touch(ACTION.UP), 650);
      return;
    }
    if (m.click) {
      touch(ACTION.DOWN);
      touch(ACTION.UP);
      if (m.click === "double") {
        touch(ACTION.DOWN);
        touch(ACTION.UP);
      }
    } else if (m.press === "down") {
      v.down = true;
      touch(ACTION.DOWN);
    } else if (m.press === "up") {
      v.down = false;
      touch(ACTION.UP);
    } else if (v.down) touch(ACTION.MOVE);
  }

  const APP = "com.yasha.pocketdesk";
  const RUNTIME = [
    "READ_SMS",
    "SEND_SMS",
    "RECEIVE_SMS",
    "READ_CALL_LOG",
    "CALL_PHONE",
    "ANSWER_PHONE_CALLS",
    "READ_PHONE_STATE",
    "READ_CONTACTS",
    "READ_MEDIA_IMAGES",
    "READ_MEDIA_VIDEO",
    "POST_NOTIFICATIONS",
    "BLUETOOTH_CONNECT",
  ];
  async function grantAll(serial) {
    const a = await adb();
    const sh = (c) => a.shell(serial, c, { timeout: 10000 });
    if (!(await sh(`pm path ${APP}`)).out.includes("package:"))
      throw new Error("the PocketDesk app is not on the phone");
    for (const p of RUNTIME) await sh(`pm grant ${APP} android.permission.${p}`);
    await sh(`cmd notification allow_listener ${APP}/${APP}.hub.HubNotifications`);
    await sh(`cmd notification allow_dnd ${APP}`);
    await sh(`appops set ${APP} WRITE_SETTINGS allow`);
    await sh(`appops set ${APP} MANAGE_EXTERNAL_STORAGE allow`);
    // Android 13+ greys out notification access for sideloaded apps until this is allowed.
    await sh(`appops set ${APP} ACCESS_RESTRICTED_SETTINGS allow`);
    // Lets the app switch wireless debugging back on when the PC needs it (MIUI and others turn it off).
    await sh(`pm grant ${APP} android.permission.WRITE_SECURE_SETTINGS`);
  }

  // Wireless debugging moves to a new port when the phone sleeps or changes network, and some phones
  // switch it off.
  let lastSerial = null;
  let askedOn = 0;
  const phoneApps = () => [...clients()].filter((w) => w._authed && w._android && w.readyState === 1);
  const rejoin = setInterval(async () => {
    if (!st.adb || (!viewers().length && !phoneApps().length) || rejoin.busy) return;
    rejoin.busy = true;
    try {
      const had = st.serial;
      await devices({ reconnect: !had });
      if (!st.serial && lastSerial && Date.now() - askedOn > 60_000) {
        askedOn = Date.now();
        for (const p of phoneApps()) send(p, { type: "phone_req", svc: "adb", op: "wifi_on", rid: 0 });
      }
      if (st.serial !== lastSerial && st.serial) lastSerial = st.serial;
      if (st.serial !== had) await tellAll();
    } catch {
    } finally {
      rejoin.busy = false;
    }
  }, 20_000);
  rejoin.unref?.();

  // A phone on a USB cable reaches this daemon at its own 127.0.0.1 through adb reverse, so the
  // phone app links with no shared network at all (a train, a guest Wi-Fi that isolates devices).
  const reversed = new Set();
  const usbLink = setInterval(async () => {
    if (!ctx.usbPort || (!st.adb && !findAdb()) || usbLink.busy) return;
    usbLink.busy = true;
    try {
      const a = await adb();
      const usb = (await a.devices()).filter((d) => d.state === "device" && !d.wireless).map((d) => d.serial);
      for (const s of usb)
        if (!reversed.has(s)) {
          // The phone dials its own 127.0.0.1 on the daemon's usual port; it lands on the USB port here.
          const r = await a.run(["-s", s, "reverse", `tcp:${ctx.port}`, `tcp:${ctx.usbPort}`], {
            timeout: 8000,
          });
          if (r.code === 0) reversed.add(s);
        }
      for (const s of [...reversed]) if (!usb.includes(s)) reversed.delete(s);
    } catch {
    } finally {
      usbLink.busy = false;
    }
  }, 10_000);
  usbLink.unref?.();

  const err = (ws, op, e) => send(ws, { type: "adb_error", op, message: e?.message || String(e) });
  const viewOf = (ws, id) => {
    const v = st.views.get(Number(id));
    return v && v.owner === ws ? v : null;
  };

  const this_ = {
    async adb_state(ws, msg) {
      try {
        send(ws, await state(!!msg.reconnect));
      } catch (e) {
        err(ws, "state", e);
      }
    },
    async adb_setup(ws) {
      try {
        await adb();
        send(ws, await state(true));
      } catch (e) {
        err(ws, "setup", e);
      }
    },
    async adb_select(ws, msg) {
      const list = await devices().catch(() => []);
      if (list.some((d) => d.serial === msg.serial && d.state === "device")) st.serial = msg.serial;
      send(ws, await state(false));
    },
    async adb_pair(ws, msg) {
      try {
        const a = await adb();
        const r = await a.pair(String(msg.host), Number(msg.port), String(msg.code));
        if (!r.ok) throw new Error(r.text.split("\n").pop() || "pairing failed");
        // The connect port differs from the pairing one; the phone announces it over mDNS.
        for (let i = 0; i < 6 && !(await devices({ reconnect: true })).some((d) => d.state === "device"); i++)
          await new Promise((r) => setTimeout(r, 1000));
        await tellAll();
      } catch (e) {
        err(ws, "pair", e);
      }
    },
    async adb_connect(ws, msg) {
      try {
        const r = await (await adb()).connect(String(msg.host), Number(msg.port) || 5555);
        if (!r.ok) throw new Error(r.text || "connect failed");
        await tellAll();
      } catch (e) {
        err(ws, "connect", e);
      }
    },
    async adb_qr_start(ws) {
      try {
        const a = await adb();
        st.qr?.stop();
        st.qr = startAdbQr({
          adb: a,
          onPaired: async () => {
            for (
              let i = 0;
              i < 8 && !(await devices({ reconnect: true })).some((d) => d.state === "device");
              i++
            )
              await new Promise((r) => setTimeout(r, 1000));
            await tellAll();
          },
          onEnd: (why) => {
            st.qr = null;
            for (const w of viewers()) send(w, { type: "adb_qr_end", why });
          },
        });
        send(ws, { type: "adb_qr", text: st.qr.text });
      } catch (e) {
        err(ws, "qr", e);
      }
    },
    async adb_qr_stop() {
      st.qr?.stop();
    },
    async adb_disconnect(_ws) {
      if (st.serial) await (await adb()).disconnect(st.serial);
      for (const v of [...st.views.values()]) close(v);
      st.serial = null;
      await tellAll();
    },
    async adb_open(ws, msg) {
      try {
        await open(ws, msg);
      } catch (e) {
        err(ws, "open", e);
      }
    },
    async adb_close(ws, msg) {
      const v = viewOf(ws, msg.id);
      if (v) close(v);
    },
    async adb_input(ws, msg) {
      if (!canControl(ws)) return blocked(ws, "input");
      const v = viewOf(ws, msg.id);
      if (v) input(v, msg);
    },
    async adb_apps(ws, msg) {
      try {
        const serial = needSerial();
        if (msg.refresh || !st.apps.has(serial))
          st.apps.set(serial, await Session.listApps(await adb(), serial));
        send(ws, { type: "adb_apps", apps: st.apps.get(serial) });
      } catch (e) {
        err(ws, "apps", e);
      }
    },
    async adb_cameras(ws) {
      try {
        send(ws, { type: "adb_cameras", cameras: await Session.listCameras(await adb(), needSerial()) });
      } catch (e) {
        err(ws, "cameras", e);
      }
    },
    /** The PC's keyboard on the phone without a window: keys and text into whatever is in front. */
    async adb_type(ws, msg) {
      if (!canControl(ws)) return blocked(ws, "type");
      try {
        hookSocket(ws);
        const s = await control();
        if (ws.readyState !== undefined && ws.readyState !== 1) return;
        if (!canControl(ws)) return blocked(ws, "type");
        if (typeof msg.text === "string" && msg.text) s.text(msg.text.slice(0, 300));
        if (typeof msg.code === "string") {
          ws._adbKeys ||= new KeyState();
          const e = ws._adbKeys.event(msg.code, !!msg.down);
          if (e) s.key(msg.down ? ACTION.DOWN : ACTION.UP, e.keycode, e.meta, msg.repeat ? 1 : 0);
        }
      } catch (e) {
        err(ws, "type", e);
      }
    },
    /** This PC's game controllers on the phone; [pad] is the browser's gamepad index. */
    async adb_gamepad(ws, msg) {
      if (!canControl(ws)) return blocked(ws, "gamepad");
      try {
        hookSocket(ws);
        const s = await control();
        if (ws.readyState !== undefined && ws.readyState !== 1) return;
        if (!canControl(ws)) return blocked(ws, "gamepad");
        const pad = Math.max(0, Math.min(3, Number(msg.pad) | 0));
        const id = 3 + pad;
        ws._adbPads ||= new Map();
        let pads = ws._adbPads.get(s);
        if (!pads) ws._adbPads.set(s, (pads = new Set()));
        if (msg.connected === false) {
          if (pads.delete(id)) {
            const other = [...clients()].some((w) => w !== ws && w._adbPads?.get(s)?.has(id));
            if (!other) {
              s._pads?.delete(id);
              s.uhidDestroy(id);
            }
          }
          return;
        }
        pads.add(id);
        s._pads ||= new Set();
        if (!s._pads.has(id)) {
          s._pads.add(id);
          s.uhidCreate(id, 0x045e, 0x028e, "Microsoft X-Box 360 Pad", PAD_DESC);
        }
        s.uhidInput(id, padReport(msg.buttons, msg.axes));
      } catch (e) {
        err(ws, "gamepad", e);
      }
    },
    /** Everything the phone features depend on, checked at once for the Connect page. */
    async phone_doctor(ws) {
      const fsMod = await import("node:fs");
      const { findNative, runOut } = await import("../native.js");
      const win = process.platform === "win32";
      const checks = [];
      const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
      const toolsReady = !!findAdb() && fsMod.existsSync(serverPath());
      add(
        "adb and scrcpy-server",
        toolsReady,
        toolsReady ? "ready" : "fetched on first use from the Connect page",
      );
      let list = [];
      try {
        if (toolsReady) list = await devices({ reconnect: true });
      } catch {}
      const ready = list.filter((d) => d.state === "device");
      add(
        "Phone control",
        ready.length,
        ready.length
          ? ready.map((d) => `${d.model || d.serial} (${d.wireless ? "Wi-Fi" : "USB"})`).join(", ")
          : list.some((d) => d.state === "unauthorized")
            ? "allow USB debugging on the phone"
            : "pair with wireless debugging or plug in a USB cable",
      );
      const app = [...clients()].some((w) => w._authed && w._android && w.readyState === 1);
      add("PocketDesk app on the phone", app, app ? "connected" : "open the app and connect it to this PC");
      const ff = process.env.FFMPEG_PATH || "ffmpeg";
      add(
        "ffmpeg",
        !process.env.FFMPEG_PATH || fsMod.existsSync(ff),
        "decodes the phone camera for the webcam",
      );
      if (win) {
        const ws2 = await webcam.status();
        add(
          "Webcam helper",
          ws2.supported && ws2.registered,
          !ws2.supported
            ? ws2.reason
            : ws2.registered
              ? "PocketDesk Webcam registered"
              : "set it up on the Camera page",
        );
        const pad = findNative("pocketdesk-pad");
        const vigem =
          (await runOut("powershell.exe", [
            "-NoProfile",
            "-Command",
            "(Get-Service ViGEmBus -ErrorAction SilentlyContinue).Status",
          ])) === "Running";
        add(
          "Controller (ViGEmBus)",
          pad && vigem,
          !pad ? "the controller helper is not installed" : vigem ? "ready" : "install the ViGEmBus driver",
        );
        const vdd =
          (await runOut("powershell.exe", [
            "-NoProfile",
            "-Command",
            "@(Get-PnpDevice -Class Display -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -contains 'Root\\MttVDD' }).Count",
          ])) !== "0";
        add(
          "Extra screen driver",
          vdd,
          vdd ? "installed" : "installed on first use (one administrator prompt)",
        );
        // What keeps a phone from reaching this PC on the same Wi-Fi: the firewall and a Public network.
        const net = await netState(runOut, ctx.port);
        checks.push({
          name: "Firewall lets phones in",
          ok: net.portOpen,
          detail: net.portOpen
            ? `TCP ${ctx.port} is allowed in`
            : `Windows Firewall may block TCP ${ctx.port}: phones on the Wi-Fi cannot reach this PC`,
          fix: net.portOpen ? undefined : "firewall",
        });
        checks.push({
          name: "Network type",
          ok: !net.public,
          detail: net.public
            ? `"${net.public}" is a Public network, where Windows hides this PC from others`
            : net.names || "private",
          fix: net.public ? "private" : undefined,
        });
        checks.push({
          name: "Wireless debugging discovery (mDNS)",
          ok: net.mdnsOpen,
          detail: net.mdnsOpen
            ? "UDP 5353 allowed in"
            : "UDP 5353 is blocked, so this PC may not see the phone's wireless debugging",
          fix: net.mdnsOpen ? undefined : "mdns",
        });
        if (net.addresses) add("This PC's addresses", true, net.addresses);
      }
      send(ws, { type: "phone_doctor", checks });
    },
    /** One fix from Check everything, run elevated (a single administrator prompt on this PC). */
    async phone_doctor_fix(ws, msg) {
      if (process.platform !== "win32" || !ws._loopback)
        return send(ws, { type: "adb_progress", text: "Fixes run from the page on this PC itself." });
      const port = Number(ctx.port) || 8765;
      const cmds = {
        firewall: `New-NetFirewallRule -DisplayName 'PocketDesk (TCP ${port})' -Direction Inbound -Protocol TCP -LocalPort ${port} -Action Allow -Profile Any`,
        mdns: "New-NetFirewallRule -DisplayName 'PocketDesk (mDNS for wireless debugging)' -Direction Inbound -Protocol UDP -LocalPort 5353 -Action Allow -Profile Private,Domain",
        private:
          "Get-NetConnectionProfile | Where-Object NetworkCategory -eq 'Public' | Set-NetConnectionProfile -NetworkCategory Private",
      };
      const cmd = cmds[msg.id];
      if (!cmd) return send(ws, { type: "adb_progress", text: "Unknown fix." });
      const enc = Buffer.from(cmd, "utf16le").toString("base64");
      const { runOut } = await import("../native.js");
      await runOut("powershell.exe", [
        "-NoProfile",
        "-Command",
        `Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-EncodedCommand','${enc}'`,
      ]);
      send(ws, { type: "adb_progress", text: "Done. Running the checks again…" });
      await this_.phone_doctor(ws);
    },
    /** Installs the PocketDesk app on the phone from the latest release (fetched once, about 11 MB). */
    async adb_install_app(ws) {
      try {
        const serial = needSerial();
        const rel = await (
          await fetch("https://api.github.com/repos/Yash-Awasthi/PocketDesk/releases/latest", {
            headers: { "user-agent": "PocketDesk" },
          })
        ).json();
        const asset = (rel.assets || []).find((a) => /\.apk$/i.test(a.name));
        if (!asset) throw new Error("the latest release has no app");
        const dir = path.join(path.dirname(serverPath()), "apk");
        fs.mkdirSync(dir, { recursive: true });
        const apk = path.join(dir, path.basename(asset.name));
        if (!fs.existsSync(apk) || fs.statSync(apk).size !== asset.size) {
          send(ws, { type: "adb_progress", text: `Downloading ${asset.name}…` });
          const res = await fetch(asset.browser_download_url, { headers: { "user-agent": "PocketDesk" } });
          if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
          fs.writeFileSync(`${apk}.part`, Buffer.from(await res.arrayBuffer()));
          fs.renameSync(`${apk}.part`, apk);
        }
        send(ws, { type: "adb_progress", text: "Installing on the phone…" });
        const r = await (await adb()).install(serial, apk);
        if (!/Success/.test(r.out))
          throw new Error((r.out + r.err).trim().split("\n").pop() || "install failed");
        await grantAll(serial);
        send(ws, {
          type: "adb_progress",
          text: "The app is installed with its permissions; open it on the phone to connect it to this PC.",
        });
      } catch (e) {
        err(ws, "install", e);
      }
    },
    /** Every permission the phone app's features use, granted over phone control instead of one by one. */
    async adb_grant_app(ws) {
      try {
        await grantAll(needSerial());
        send(ws, { type: "adb_progress", text: "Permissions granted to the phone app." });
      } catch (e) {
        err(ws, "grant", e);
      }
    },
    /**
     * The phone's shared storage over phone control, shaped like phone_fs so the Files page uses either:
     * list, read (chunks), write (chunks, append), mkdir, delete, rename.
     */
    async adb_fs(ws, msg) {
      const reply = (o) => send(ws, { type: "phone_fs_result", rid: msg.rid, ...o });
      try {
        if (!["list", "read"].includes(msg.op) && !canControl(ws))
          throw new Error(!controlAllowed() ? "control is paused on the PC" : "view only");
        const a = await adb(),
          serial = needSerial();
        const root = "/sdcard";
        const clean = (p) => String(p).replaceAll(String.fromCharCode(92), "/");
        const safeRel = (p, fallback = "/") => {
          const raw = clean(p === undefined || p === null ? fallback : p);
          if (raw.includes("\u0000") || raw.split("/").includes("..")) throw new Error("bad path");
          return raw;
        };
        const rel = safeRel(msg.path);
        const abs = (p) => {
          const raw = safeRel(p, "");
          return `${root}/${raw.replace(/^\/+/, "")}`.replace(/\/+$/, "") || root;
        };
        const q = (s) => `'${String(s).replaceAll("'", `'"'"'`)}'`;
        const sh = async (c) => {
          const r = await a.shell(serial, c, { timeout: 30000 });
          if (r.code !== 0) throw new Error((r.err || r.out).trim().split("\n").pop() || "failed");
          return r.out;
        };
        switch (msg.op) {
          case "list": {
            // name<TAB>type<TAB>size<TAB>mtime per entry; toybox stat is on every Android since 6.
            const out = await sh(
              `cd ${q(abs(rel))} || exit 1; for f in * .[!.]*; do [ -e "$f" ] && stat -c '%n\t%F\t%s\t%Y' -- "$f"; done; true`,
            );
            const items = out
              .split("\n")
              .filter(Boolean)
              .map((l) => {
                const [name, type, size, mtime] = l.split("\t");
                return { name, dir: /directory/.test(type), size: Number(size), mtime: Number(mtime) * 1000 };
              })
              .sort((x, y) => y.dir - x.dir || x.name.localeCompare(y.name));
            return reply({ path: rel.startsWith("/") ? rel : `/${rel}`, items });
          }
          case "read": {
            const CH = 512 << 10,
              off = Math.max(0, Math.floor(Number(msg.offset) || 0));
            const size = Number((await sh(`stat -c %s ${q(abs(rel))}`)).trim());
            const r = await a.run(
              [
                "-s",
                serial,
                "exec-out",
                `dd if=${q(abs(rel))} bs=4096 skip=${Math.floor(off / 4096)} count=${CH / 4096} 2>/dev/null`,
              ],
              { timeout: 60000 },
            );
            if (r.code !== 0)
              throw new Error((r.err || r.out || "read failed").trim().split("\n").pop() || "read failed");
            const data = r.raw.subarray(off % 4096);
            return reply({ data: data.toString("base64"), size, eof: off + data.length >= size });
          }
          case "write": {
            const target = abs(rel);
            const tmp = uploadTemp("afs", ws._clientId, target);
            const buf = Buffer.from(String(msg.data || ""), "base64");
            if (msg.append) fs.appendFileSync(tmp, buf);
            else fs.writeFileSync(tmp, buf);
            // Gathered here and pushed once, with the last chunk.
            if (msg.last === false) return reply({ ok: true });
            try {
              const r = await a.push(serial, tmp, target);
              if (r.code !== 0) throw new Error((r.err || r.out || "").trim() || "push failed");
              return reply({ ok: true });
            } finally {
              fs.rmSync(tmp, { force: true });
            }
          }
          case "mkdir":
            await sh(`mkdir -p ${q(abs(rel))}`);
            return reply({ ok: true });
          case "delete":
            if (abs(rel) === root) throw new Error("refusing to delete the shared storage root");
            await sh(`rm -rf ${q(abs(rel))}`);
            return reply({ ok: true });
          case "rename": {
            const dest = abs(String(msg.to || ""));
            if (abs(rel) === root || dest === root)
              throw new Error("refusing to change the shared storage root");
            await sh(`mv ${q(abs(rel))} ${q(dest)}`);
            return reply({ ok: true });
          }
          default:
            throw new Error(`unknown op: ${msg.op}`);
        }
      } catch (e) {
        reply({ error: e.message });
      }
    },
    async adb_webcam_status(ws) {
      send(ws, { type: "adb_webcam", ...(await webcam.status()) });
    },
    async adb_webcam_register(ws) {
      try {
        await webcam.register();
      } catch (e) {
        err(ws, "webcam", e);
      }
      send(ws, { type: "adb_webcam", ...(await webcam.status()) });
    },
    /** The phone's camera as the PC's webcam, until turned off or the phone goes. */
    async adb_webcam(ws, msg) {
      try {
        if (!msg.on) {
          webcam.stop();
          return send(ws, { type: "adb_webcam", ...(await webcam.status()) });
        }
        const facing = msg.facing === "front" ? "front" : "back";
        const opts = {
          video: true,
          audio: false,
          control: true,
          videoSource: "camera",
          cameraFacing: facing,
          cameraFps: 30,
          maxSize: 1920,
          videoBitRate: 8e6,
        };
        if (/^[0-9]{2,5}x[0-9]{2,5}$/.test(String(msg.size || ""))) opts.cameraSize = msg.size;
        const serial = needSerial();
        const s = new Session(await adb(), serial, opts);
        webcam.facing = facing;
        webcam.start(s, (await devices().catch(() => [])).find((d) => d.serial === serial)?.model || "Phone");
        webcam.once("change", async () => {
          for (const w of viewers()) send(w, { type: "adb_webcam", ...(await webcam.status()) });
        });
        await s.start();
        send(ws, { type: "adb_webcam", ...(await webcam.status()) });
      } catch (e) {
        webcam.stop();
        err(ws, "webcam", e);
      }
    },
    async adb_clipboard_set(ws, msg) {
      if (!canControl(ws)) return blocked(ws, "clipboard");
      try {
        (await control()).setClipboard(String(msg.text ?? "").slice(0, 200_000), !!msg.paste);
      } catch (e) {
        err(ws, "clipboard", e);
      }
    },
    async adb_clipboard_get(ws) {
      if (!canControl(ws)) return blocked(ws, "clipboard");
      try {
        (await control()).getClipboard();
      } catch (e) {
        err(ws, "clipboard", e);
      }
    },
    async adb_screenshot(ws) {
      try {
        const png = await (await adb()).screencap(needSerial());
        if (!png?.length) throw new Error("screenshot failed");
        timeline.add("shot", "Phone screenshot", "Saved on this PC");
        send(ws, { type: "adb_screenshot", png: png.toString("base64") });
      } catch (e) {
        err(ws, "screenshot", e);
      }
    },
    /** A file from the PC into the phone's Downloads, in chunks; the last one pushes it. */
    async adb_push(ws, msg) {
      if (!canControl(ws))
        return send(ws, {
          type: "adb_push",
          rid: msg.rid,
          ok: false,
          error: !controlAllowed() ? "control is paused on the PC" : "view only",
        });
      try {
        const name = path.basename(String(msg.name || "")).replace(/[\\/:*?"<>|]/g, "_");
        if (!name || name === "." || name === "..") throw new Error("name required");
        const tmp = uploadTemp("push", ws._clientId, name);
        const data = Buffer.from(String(msg.data || ""), "base64");
        if (msg.offset) fs.appendFileSync(tmp, data);
        else fs.writeFileSync(tmp, data);
        if (!msg.last) return send(ws, { type: "adb_push", rid: msg.rid, ok: true });
        const remote = `/sdcard/Download/${name}`;
        const serial = needSerial();
        try {
          const r = await (await adb()).push(serial, tmp, remote);
          if (r.code !== 0) throw new Error(r.err.trim() || r.out.trim() || "push failed");
          await (
            await adb()
          )
            .shell(
              serial,
              `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d 'file://${remote.replace(/'/g, "")}'`,
              { timeout: 8000 },
            )
            .catch(() => {});
          timeline.add("file", name, "Sent to the phone's Downloads");
          send(ws, { type: "adb_push", rid: msg.rid, ok: true, done: true, path: remote });
        } finally {
          fs.rmSync(tmp, { force: true });
        }
      } catch (e) {
        send(ws, { type: "adb_push", rid: msg.rid, ok: false, error: e.message });
      }
    },
    /** Quick settings the shell user may change: Wi-Fi, Bluetooth, data, brightness, stay-awake, a URL. */
    async adb_action(ws, msg) {
      if (!canControl(ws)) return blocked(ws, "action");
      const cmds = {
        wifi_on: "svc wifi enable",
        wifi_off: "svc wifi disable",
        bt_on: "svc bluetooth enable",
        bt_off: "svc bluetooth disable",
        data_on: "svc data enable",
        data_off: "svc data disable",
        lock: "input keyevent 26",
        wake: "input keyevent 224",
        unlock_swipe: "input keyevent 82",
        rotate_auto: "settings put system accelerometer_rotation 1",
        rotate_lock: "settings put system accelerometer_rotation 0",
        dnd_on: "cmd notification set_dnd priority",
        dnd_off: "cmd notification set_dnd off",
      };
      try {
        const a = await adb(),
          serial = needSerial();
        let cmd = cmds[msg.action];
        if (msg.action === "brightness")
          cmd = `settings put system screen_brightness ${Math.max(0, Math.min(255, Number(msg.value) | 0))}`;
        if (msg.action === "volume")
          cmd = `cmd media_session volume --stream 3 --set ${Math.max(0, Math.min(25, Number(msg.value) | 0))}`;
        if (msg.action === "open_url") {
          const url = String(msg.value || "");
          if (!/^https?:\/\/[^\s'"]+$/.test(url)) throw new Error("http(s) URL required");
          cmd = `am start -a android.intent.action.VIEW -d '${url}'`;
        }
        if (msg.action === "battery") {
          const r = await a.shell(serial, "dumpsys battery", { timeout: 8000 });
          const get = (k) => new RegExp(`^\\s*${k}: (.+)$`, "m").exec(r.out)?.[1]?.trim();
          return send(ws, {
            type: "adb_action",
            action: "battery",
            level: Number(get("level")),
            charging: get("status") === "2" || get("AC powered") === "true" || get("USB powered") === "true",
            temp: Number(get("temperature")) / 10,
          });
        }
        if (!cmd) throw new Error(`unknown action: ${msg.action}`);
        const r = await a.shell(serial, cmd, { timeout: 10000 });
        send(ws, {
          type: "adb_action",
          action: msg.action,
          ok: r.code === 0,
          out: (r.out || r.err).trim().slice(0, 500),
        });
      } catch (e) {
        err(ws, "action", e);
      }
    },
  };
  return this_;
}
