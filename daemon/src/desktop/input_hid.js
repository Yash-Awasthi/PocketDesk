/**
 * RM3 HID input backend: keystrokes and clicks as standard HID reports to a virtual device, so
 * input arrives as ordinary HID events rather than synthesised ones. It sits behind the plan4
 * backend seam in capture.js: when no virtual HID device answers, the controller stays on
 * sendinput and the reason lands on inputBackend for the status note.
 */

import net from "node:net";
import { inputError } from "./input.js";

const IS_WIN = process.platform === "win32";

/** The named pipe the virtual-HID helper serves; native/ may follow the pad ViGEmBus pattern. */
export const HID_PIPE = "\\\\.\\pipe\\pocketdesk-hid";

/** Report kinds on the pipe: one kind byte, then the fixed-size HID report payload. */
export const REPORT_KEYBOARD = 1;
export const REPORT_MOUSE_RELATIVE = 2;
export const REPORT_MOUSE_ABSOLUTE = 3;

/** Modifier bits in the keyboard report's first byte. */
export const MOD_LCTRL = 0x01;
export const MOD_LSHIFT = 0x02;
export const MOD_LALT = 0x04;
export const MOD_LGUI = 0x08;
export const MOD_RCTRL = 0x10;
export const MOD_RSHIFT = 0x20;
export const MOD_RALT = 0x40;
export const MOD_RGUI = 0x80;

/** Mouse button bits in the mouse report's first byte. */
export const BTN_LEFT = 0x01;
export const BTN_RIGHT = 0x02;
export const BTN_MIDDLE = 0x04;

/** Standard boot-protocol keyboard report descriptor: 8-byte reports (mods, reserved, six keys). */
export const KEYBOARD_DESCRIPTOR = [
  0x05,
  0x01, // Usage Page (Generic Desktop)
  0x09,
  0x06, // Usage (Keyboard)
  0xa1,
  0x01, // Collection (Application)
  0x05,
  0x07, //   Usage Page (Keyboard)
  0x15,
  0x00, //   Logical Minimum (0)
  0x25,
  0x01, //   Logical Maximum (1)
  0x75,
  0x01, //   Report Size (1)
  0x95,
  0x08, //   Report Count (8)
  0x09,
  0xe0, //   Usage (LeftControl)
  0x09,
  0xe1, //   Usage (LeftShift)
  0x09,
  0xe2, //   Usage (LeftAlt)
  0x09,
  0xe3, //   Usage (LeftGUI)
  0x09,
  0xe4, //   Usage (RightControl)
  0x09,
  0xe5, //   Usage (RightShift)
  0x09,
  0xe6, //   Usage (RightAlt)
  0x09,
  0xe7, //   Usage (RightGUI)
  0x81,
  0x02, //   Input (Data, Variable, Absolute)
  0x75,
  0x08, //   Report Size (8)
  0x95,
  0x01, //   Report Count (1)
  0x81,
  0x01, //   Input (Constant) reserved byte
  0x75,
  0x08, //   Report Size (8)
  0x95,
  0x06, //   Report Count (6)
  0x09,
  0x00, //   Usage (Reserved, key scan codes)
  0x81,
  0x00, //   Input (Data, Array, Absolute)
  0xc0, // End Collection
];

/** Standard mouse report descriptor: 5-byte relative and 7-byte absolute reports, wheel and hwheel. */
export const MOUSE_DESCRIPTOR = [
  0x05,
  0x01, // Usage Page (Generic Desktop)
  0x09,
  0x02, // Usage (Mouse)
  0xa1,
  0x01, // Collection (Application)
  0x09,
  0x01, //   Usage (Pointer)
  0xa1,
  0x00, //   Collection (Physical)
  0x05,
  0x09, //     Usage Page (Button)
  0x19,
  0x00, //     Logical Minimum (0)
  0x29,
  0x01, //     Logical Maximum (1)
  0x75,
  0x01, //     Report Size (1)
  0x95,
  0x05, //     Report Count (5)
  0x09,
  0x01, //     Usage (Button 1)
  0x09,
  0x02, //     Usage (Button 2)
  0x09,
  0x03, //     Usage (Button 3)
  0x09,
  0x04, //     Usage (Button 4)
  0x09,
  0x05, //     Usage (Button 5)
  0x81,
  0x02, //     Input (Data, Variable, Absolute)
  0x75,
  0x03, //     Report Size (3)
  0x95,
  0x01, //     Report Count (1)
  0x81,
  0x01, //     Input (Constant) padding to a byte
  0x05,
  0x01, //     Usage Page (Generic Desktop)
  0x15,
  0x00, //     Logical Minimum (0)
  0x26,
  0xff,
  0x7f, //     Logical Maximum (32767)
  0x75,
  0x10, //     Report Size (16)
  0x95,
  0x02, //     Report Count (2)
  0x09,
  0x30, //     Usage (X)
  0x09,
  0x31, //     Usage (Y)
  0x81,
  0x02, //     Input (Data, Variable, Absolute)
  0x15,
  0x81, //     Logical Minimum (-127)
  0x25,
  0x7f, //     Logical Maximum (127)
  0x75,
  0x08, //     Report Size (8)
  0x95,
  0x02, //     Report Count (2)
  0x09,
  0x38, //     Usage (Wheel)
  0x09,
  0x48, //     Usage (Horizontal Wheel)
  0x81,
  0x82, //     Input (Data, Variable, Relative)
  0xc0, //     End Collection (Physical)
  0xc0, //   End Collection (Application)
];

/** Windows virtual key -> HID keyboard usage (page 0x07). Keys left unmapped fall back to sendinput. */
export const VK_TO_HID = (() => {
  const m = {
    0x08: 0x2a, // Backspace
    0x09: 0x2b, // Tab
    0x0d: 0x28, // Enter
    0x1b: 0x29, // Escape
    0x20: 0x2c, // Space
    0x13: 0x48, // Pause
    0x14: 0x39, // CapsLock
    0x2c: 0x46, // PrintScreen
    0x2d: 0x49, // Insert
    0x2e: 0x4c, // Delete
    0x21: 0x4b, // PageUp
    0x22: 0x4e, // PageDown
    0x24: 0x4a, // Home
    0x23: 0x4d, // End
    0x25: 0x50, // Left
    0x27: 0x4f, // Right
    0x28: 0x51, // Down
    0x26: 0x52, // Up
    0x10: 0xe1, // Shift
    0x11: 0xe0, // Control
    0x12: 0xe2, // Menu (Alt)
    0x5b: 0xe3, // Left Windows
    0x5c: 0xe7, // Right Windows
    0x90: 0x53, // NumLock
    0x91: 0x47, // ScrollLock
    0xc0: 0x35, // Grave accent
    0xdb: 0x2f, // Left bracket
    0xdc: 0x31, // Backslash
    0xdd: 0x30, // Right bracket
    0xde: 0x34, // Quote
    0xba: 0x33, // Semicolon
    0xbb: 0x2e, // Equal
    0xbc: 0x36, // Comma
    0xbd: 0x2d, // Minus
    0xbe: 0x37, // Period
    0xbf: 0x38, // Slash
  };
  for (let i = 0; i < 26; i++) m[0x41 + i] = 0x04 + i; // A-Z
  for (let i = 0; i < 10; i++) m[0x30 + i] = 0x1e + i; // 0-9
  for (let i = 0; i < 12; i++) m[0x70 + i] = 0x3a + i; // F1-F12
  return m;
})();

/** ASCII char -> { usage, shift } for type(): text typed via scan codes, shift where the key needs it. */
export const CHAR_TO_HID = (() => {
  const m = {};
  const add = (ch, usage, shift) => {
    m[ch] = { usage, shift };
  };
  const lower = "abcdefghijklmnopqrstuvwxyz";
  for (let i = 0; i < lower.length; i++) {
    add(lower[i], 0x04 + i, false);
    add(lower[i].toUpperCase(), 0x04 + i, true);
  }
  const digits = "0123456789";
  for (let i = 0; i < digits.length; i++) add(digits[i], 0x1e + i, false);
  const shifted = {
    "!": 0x1e,
    "@": 0x1f,
    "#": 0x20,
    $: 0x21,
    "%": 0x22,
    "^": 0x23,
    "&": 0x24,
    "*": 0x25,
    "(": 0x26,
    ")": 0x27,
    _: 0x2d,
    "+": 0x2e,
    "{": 0x2f,
    "}": 0x30,
    "|": 0x31,
    ":": 0x33,
    '"': 0x34,
    "~": 0x35,
    "<": 0x36,
    ">": 0x37,
    "?": 0x38,
  };
  for (const [ch, usage] of Object.entries(shifted)) add(ch, usage, true);
  add(" ", 0x2c, false);
  add("-", 0x2d, false);
  add("=", 0x2e, false);
  add("[", 0x2f, false);
  add("]", 0x30, false);
  add("\\", 0x31, false);
  add(";", 0x33, false);
  add("'", 0x34, false);
  add("`", 0x35, false);
  add(",", 0x36, false);
  add(".", 0x37, false);
  add("/", 0x38, false);
  add("\n", 0x28, false);
  add("\r", 0x28, false);
  add("\t", 0x2b, false);
  return m;
})();

/** The virtual screen's size when the monitors are not known yet; absolute moves scale onto it. */
const DEFAULT_BOUNDS = { width: 1920, height: 1080 };

/**
 * @typedef {Object} MouseArgs
 * @property {number} [x]
 * @property {number} [y]
 * @property {number} [dx]
 * @property {number} [dy]
 * @property {string} [click]
 * @property {string} [press]
 * @property {string} [button]
 * @property {number} [wheel]
 * @property {number} [hwheel]
 */

/**
 * @typedef {Object} KeyArgs
 * @property {number} key
 * @property {string[]} [mods]
 * @property {string} [press]
 */

/**
 * @typedef {Object} HidDevice
 * @property {(kind: number, payload: number[] | Buffer) => Promise<unknown>} write - One framed report; writes stay in order.
 * @property {() => void} close - Release the device.
 */

/** 8-byte boot keyboard report: modifiers byte, reserved byte, six key slots (0 = none). */
export function keyboardReport(mods, codes) {
  const b = Buffer.alloc(8);
  b[0] = mods & 0xff;
  b[1] = 0;
  for (let i = 0; i < 6; i++) b[2 + i] = (codes[i] ?? 0) & 0xff;
  return b;
}

/** 5-byte relative mouse report: buttons, dx, dy, wheel, horizontal wheel (wheels in notches). */
export function mouseRelativeReport(buttons, dx, dy, wheel, hwheel) {
  const b = Buffer.alloc(5);
  b[0] = buttons & 0xff;
  b[1] = dx & 0xff;
  b[2] = dy & 0xff;
  b[3] = wheel & 0xff;
  b[4] = hwheel & 0xff;
  return b;
}

/** 7-byte absolute mouse report: buttons, X, Y on the 0..32767 logical range, wheel, horizontal wheel. */
export function mouseAbsoluteReport(buttons, x, y, wheel, hwheel) {
  const b = Buffer.alloc(7);
  b[0] = buttons & 0xff;
  b.writeUInt16LE(x & 0xffff, 1);
  b.writeUInt16LE(y & 0xffff, 3);
  b[5] = wheel & 0xff;
  b[6] = hwheel & 0xff;
  return b;
}

/** Pixels onto the report's 0..32767 logical range, clamped; the absolute analogue of SendInput's ABSOLUTE flag. */
export function toLogical(px, extent) {
  return Math.max(0, Math.min(32767, Math.round(((Number(px) || 0) / Math.max(1, extent - 1)) * 32767)));
}

function makeDevice(sock) {
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve();
  return {
    write(kind, payload) {
      const buf = Buffer.concat([Buffer.from([kind]), Buffer.from(payload)]);
      queue = queue
        .catch(() => {})
        .then(
          () => new Promise((resolve, reject) => sock.write(buf, (err) => (err ? reject(err) : resolve()))),
        );
      return queue;
    },
    close() {
      try {
        sock.destroy();
      } catch {
        /* already down */
      }
    },
  };
}

/** Open the virtual HID device on the pipe; null when nothing is serving it (the fallback signal). */
export function openHidDevice(pipe = HID_PIPE) {
  return new Promise((resolve) => {
    if (!IS_WIN) return resolve(null);
    const sock = net.connect(pipe);
    const done = (v) => {
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(1000);
    sock.once("connect", () => done(makeDevice(sock)));
    sock.once("timeout", () => done(null));
    sock.once("error", () => done(null));
  });
}

/**
 * The HID backend behind the plan4 seam: the same op payloads the sendinput backend receives,
 * delivered as standard HID reports to a virtual device instead of SendInput, so input arrives as
 * ordinary HID events. Held buttons and modifiers persist across calls, the way a real device holds
 * them; reads (the cursor) still go through the existing helper, since a read injects nothing.
 */
export class HidInputBackend {
  /**
   * @param {import("./capture.js").DesktopController} controller
   * @param {HidDevice} device
   * @param {{getBounds?: () => {width: number, height: number} | null}} [options]
   */
  constructor(controller, device, options = {}) {
    /** @type {string} */
    this.name = "hid";
    /** @type {import("./capture.js").DesktopController} */
    this._controller = controller;
    /** @type {HidDevice} */
    this._device = device;
    /** @type {(() => {width: number, height: number} | null) | undefined} */
    this._getBounds = options.getBounds;
    /** @type {number} held mouse button bits, so press "down" survives later moves */
    this._buttons = 0;
    /** @type {number} held modifier bits across press "down" calls */
    this._mods = 0;
    /** @type {Set<number>} held key usages */
    this._held = new Set();
  }

  /** The virtual-screen size absolute moves scale onto: the injected bounds, else the monitors, else a default. */
  async _bounds() {
    const b = this._getBounds ? this._getBounds() : null;
    if (b) return b;
    if (!this._controller.monitorList) await this._controller.monitors().catch(() => {});
    const r = this._controller.frameRect;
    return r ? { width: r.w, height: r.h } : DEFAULT_BOUNDS;
  }

  /** The held-key slots for a keyboard report: usages in order, padded to six, first six kept. */
  _heldCodes() {
    return Array.from(this._held).slice(0, 6);
  }

  /**
   * Move or click the pointer. The position rides on every event report (the RHI Batch pattern),
   * so a click can never land before its move; wheel events arrive as their own report.
   * @param {MouseArgs} [args]
   * @returns {Promise<{ok: boolean, error?: string}>}
   */
  async mouse(args) {
    const a = args || /** @type {MouseArgs} */ ({});
    try {
      const bits = { left: BTN_LEFT, right: BTN_RIGHT, middle: BTN_MIDDLE };
      const tapName = a.click === "double" ? "double" : String(a.click || "");
      const tapCount = tapName === "double" ? 2 : tapName ? 1 : 0;
      const send = async (extra, wheel, hwheel) => {
        const buttons = this._buttons | extra;
        if (a.x != null && a.y != null) {
          const b = await this._bounds();
          await this._device.write(
            REPORT_MOUSE_ABSOLUTE,
            mouseAbsoluteReport(buttons, toLogical(a.x, b.width), toLogical(a.y, b.height), wheel, hwheel),
          );
        } else {
          await this._device.write(
            REPORT_MOUSE_RELATIVE,
            mouseRelativeReport(buttons, Math.round(a.dx ?? 0), Math.round(a.dy ?? 0), wheel, hwheel),
          );
        }
      };
      for (let i = 0; i < tapCount; i++) {
        const btn = bits[tapName === "double" ? "left" : tapName] ?? BTN_LEFT;
        await send(btn, 0, 0); // down
        await send(0, 0, 0); // up
      }
      if (a.press === "down" || a.press === "up") {
        const btn = bits[String(a.button || "left")] ?? BTN_LEFT;
        this._buttons = a.press === "down" ? this._buttons | btn : this._buttons & ~btn;
        await send(a.press === "down" ? btn : 0, 0, 0);
      }
      const notches = (v) => Math.max(-127, Math.min(127, Math.trunc((Number(v) || 0) / 120)));
      if (a.wheel || a.hwheel) await send(0, notches(a.wheel), notches(a.hwheel));
      // A move with no click, press or wheel still emits its own report, as the helper's move event does.
      const moved = a.x != null || a.y != null || a.dx != null || a.dy != null;
      if (moved && !tapCount && a.press !== "down" && a.press !== "up" && !a.wheel && !a.hwheel)
        await send(0, 0, 0);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: inputError("hid_device_write", e?.message) };
    }
  }

  /**
   * Press a key by virtual key code. press "down"/"up" hold the key half across calls; a tap
   * presses the requested modifiers around the key and releases them after, as sendinput does.
   * @param {KeyArgs} [args]
   * @returns {Promise<{ok: boolean, error?: string}>}
   */
  async key(args) {
    const a = args || /** @type {KeyArgs} */ ({});
    try {
      const vk = Number(a.key);
      if (!Number.isFinite(vk) || vk <= 0 || vk > 254) return { ok: false, error: "bad_vk" };
      const usage = VK_TO_HID[vk];
      if (usage == null) {
        // A key this map does not know keeps sendinput's exact behaviour instead of guessing.
        const fb = this._controller._backends.sendinput;
        return fb ? fb.key(a) : { ok: false, error: "key_unmapped" };
      }
      const modBits = { ctrl: MOD_LCTRL, alt: MOD_LALT, shift: MOD_LSHIFT, win: MOD_LGUI };
      let mods = this._mods;
      for (const name of Array.isArray(a.mods) ? a.mods : []) mods |= modBits[name] || 0;
      const press = String(a.press || "");
      if (press === "down") {
        this._mods = mods;
        this._held.add(usage);
        await this._device.write(REPORT_KEYBOARD, keyboardReport(mods, this._heldCodes()));
        return { ok: true };
      }
      if (press === "up") {
        this._held.delete(usage);
        await this._device.write(REPORT_KEYBOARD, keyboardReport(this._mods, this._heldCodes()));
        return { ok: true };
      }
      await this._device.write(REPORT_KEYBOARD, keyboardReport(mods, [usage]));
      await this._device.write(REPORT_KEYBOARD, keyboardReport(this._mods, this._heldCodes()));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: inputError("hid_device_write", e?.message) };
    }
  }

  /**
   * Type text: every character goes out as its HID scan code, shift where the key needs it.
   * Characters with no scan code (emoji and the like) are skipped, the HID analogue of a key the
   * layout does not have.
   * @param {string} text
   * @returns {Promise<{ok: boolean, error?: string}>}
   */
  async type(text) {
    try {
      const s = String(text ?? "").slice(0, 512);
      for (const ch of s) {
        const m = CHAR_TO_HID[ch];
        if (!m) continue;
        const mods = this._mods | (m.shift ? MOD_LSHIFT : 0);
        await this._device.write(REPORT_KEYBOARD, keyboardReport(mods, [m.usage]));
        await this._device.write(REPORT_KEYBOARD, keyboardReport(this._mods, this._heldCodes()));
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: inputError("hid_device_write", e?.message) };
    }
  }

  /** The pointer now: a read injects nothing, so it still comes from the existing helper. */
  async cursor() {
    const ctrl = this._controller;
    await ctrl._input.ensure();
    const r = await ctrl._input.cmd({ op: "cursor" }, 2000);
    return r?.ok
      ? { x: r.x - ctrl.origin.x, y: r.y - ctrl.origin.y, shape: r.shape, visible: r.visible }
      : null;
  }

  /** Release the virtual device. */
  close() {
    this._device.close();
  }
}

/**
 * Put the HID backend behind the seam when a virtual device answers; when none does, the
 * controller stays on sendinput and the reason lands on inputBackend for the status note. No
 * protocol message changes: the active backend name rides the existing desktop_status note.
 * @param {import("./capture.js").DesktopController} controller
 * @param {{device?: HidDevice, pipe?: string, getBounds?: () => {width: number, height: number} | null, reason?: string}} [options]
 * @returns {Promise<{name: string, reason: string}>}
 */
export async function registerHidBackend(controller, options = {}) {
  const device = options.device || (await openHidDevice(options.pipe));
  if (!device) {
    controller.inputBackend = {
      name: "sendinput",
      reason: options.reason || (IS_WIN ? "no_virtual_hid_device" : "hid_pipe_is_windows_only"),
    };
    return controller.inputBackend;
  }
  const backend = new HidInputBackend(controller, device, options);
  controller.setBackend(backend);
  controller._hidBackend = backend;
  controller.inputBackend = { name: "hid", reason: "" };
  return controller.inputBackend;
}
