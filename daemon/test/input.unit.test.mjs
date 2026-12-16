// plan4/plan5: the input backend seam. The default is sendinput; a virtual HID device registers
// the hid backend; with no device the controller falls back to sendinput and reports why.
import fs from "node:fs";
import path from "node:path";
import { check, finish, REPO } from "./helpers.mjs";
import {
  BTN_LEFT,
  CHAR_TO_HID,
  HidInputBackend,
  MOD_LSHIFT,
  REPORT_KEYBOARD,
  REPORT_MOUSE_ABSOLUTE,
  REPORT_MOUSE_RELATIVE,
  VK_TO_HID,
  keyboardReport,
  mouseAbsoluteReport,
  mouseRelativeReport,
  registerHidBackend,
  toLogical,
} from "../src/desktop/input_hid.js";

// A recording device: every write is captured so the reports can be asserted.
const recordingDevice = () => {
  const writes = [];
  return {
    writes,
    async write(kind, payload) {
      writes.push({ kind, bytes: Buffer.from(payload) });
    },
    close() {},
  };
};

// A minimal controller stub: the seam only needs setBackend, bounds, and the cursor helper.
const stubController = () => ({
  monitorList: [{ x: 0, y: 0, w: 1920, h: 1080, primary: true }],
  origin: { x: 0, y: 0 },
  frameRect: { x: 0, y: 0, w: 1920, h: 1080 },
  async monitors() {
    return { ok: true };
  },
  setBackend(b) {
    this._active = b;
    return { ok: true, backend: b.name };
  },
  _backends: {},
  _input: {
    async ensure() {},
    async cmd() {
      return { ok: true, x: 10, y: 20, shape: "arrow", visible: true };
    },
  },
});

// plan4: the seam defaults to sendinput, and the sendinput backend is registered first.
const captureSrc = fs.readFileSync(path.join(REPO, "daemon", "src", "desktop", "capture.js"), "utf8");
check("the input seam defaults to the sendinput backend", captureSrc.includes('_backendName = "sendinput"'));
check(
  "the sendinput backend is registered in the seam",
  captureSrc.includes("sendinput: new SendInputBackend(this)"),
);

// plan5: a virtual device registers the hid backend behind the seam.
{
  const c = stubController();
  const dev = recordingDevice();
  const status = await registerHidBackend(c, { device: dev });
  check("a virtual device registers the hid backend", status.name === "hid");
  check("the hid backend becomes the active one", c._active?.name === "hid");
  check(
    "the active backend name is reported on the controller",
    c.inputBackend?.name === "hid" && c.inputBackend.reason === "",
  );
}

// plan5: with no device the controller falls back to sendinput and records why.
{
  const c = stubController();
  const status = await registerHidBackend(c, {});
  check("no device falls back to sendinput", status.name === "sendinput");
  check("the fallback records a reason", typeof status.reason === "string" && status.reason.length > 0);
  check("the fallback leaves the active backend alone", c._active === undefined);
}

// plan5: the HID backend delivers the same input semantics as sendinput, as standard HID reports.
{
  const c = stubController();
  const dev = recordingDevice();
  const b = new HidInputBackend(c, dev, { getBounds: () => ({ width: 1920, height: 1080 }) });
  check("the HID backend is named hid", b.name === "hid");

  // An absolute click: move then click, each report carrying the position (the Batch pattern).
  await b.mouse({ x: 960, y: 540, click: "left" });
  check(
    "a click writes two absolute mouse reports",
    dev.writes.length === 2 && dev.writes.every((w) => w.kind === REPORT_MOUSE_ABSOLUTE),
  );
  check(
    "the click report carries the left button",
    dev.writes[0].bytes[0] === BTN_LEFT && dev.writes[1].bytes[0] === 0,
  );
  check(
    "the absolute move scales onto the 0..32767 range",
    dev.writes[0].bytes.readUInt16LE(1) === toLogical(960, 1920),
  );

  // A relative move.
  dev.writes.length = 0;
  await b.mouse({ dx: 10, dy: -5 });
  check(
    "a relative move writes a relative mouse report",
    dev.writes.length === 1 && dev.writes[0].kind === REPORT_MOUSE_RELATIVE,
  );
  check(
    "the relative report carries the delta",
    dev.writes[0].bytes[1] === 10 && dev.writes[0].bytes[2] === 0xfb,
  );

  // A key tap with a modifier.
  dev.writes.length = 0;
  await b.key({ key: 0x41, mods: ["shift"] });
  check(
    "a key tap writes two keyboard reports",
    dev.writes.length === 2 && dev.writes.every((w) => w.kind === REPORT_KEYBOARD),
  );
  check(
    "the tap report carries the shift modifier and the A usage",
    dev.writes[0].bytes[0] === MOD_LSHIFT && dev.writes[0].bytes[2] === VK_TO_HID[0x41],
  );
  check("the release report drops the key", dev.writes[1].bytes[2] === 0);

  // A held key: press down, then up.
  dev.writes.length = 0;
  await b.key({ key: 0x28, press: "down" });
  await b.key({ key: 0x28, press: "up" });
  check("a held key writes a report per half", dev.writes.length === 2);
  check("the held key uses the arrow usage", dev.writes[0].bytes[2] === VK_TO_HID[0x28]);

  // Typing text: a report per character half, shift where the key needs it.
  dev.writes.length = 0;
  await b.type("Hi!");
  check("typing writes a report per character half", dev.writes.length === 6);
  check(
    "the typed usages match the character map",
    dev.writes[0].bytes[2] === CHAR_TO_HID.H.usage &&
      dev.writes[0].bytes[0] === (CHAR_TO_HID.H.shift ? MOD_LSHIFT : 0),
  );

  // The cursor read delegates to the existing helper.
  const cur = await b.cursor();
  check("the cursor read returns the helper's position", cur?.x === 10 && cur?.y === 20);
}

// plan5: the pure report builders and maps.
const kb = keyboardReport(MOD_LSHIFT, [0x04]);
check(
  "keyboardReport is eight bytes with mods then codes",
  kb.length === 8 && kb[0] === MOD_LSHIFT && kb[2] === 0x04,
);
check("mouseRelativeReport is five bytes", mouseRelativeReport(BTN_LEFT, 1, 2, 3, 4).length === 5);
check("mouseAbsoluteReport is seven bytes", mouseAbsoluteReport(BTN_LEFT, 100, 200, 0, 0).length === 7);
check("toLogical maps the ends of the range", toLogical(0, 1920) === 0 && toLogical(1919, 1920) === 32767);
check(
  "the VK map covers letters, digits and arrows",
  VK_TO_HID[0x41] === 0x04 && VK_TO_HID[0x30] === 0x1e && VK_TO_HID[0x27] === 0x4f,
);
check("the char map uppercases with shift", CHAR_TO_HID.A.shift === true && CHAR_TO_HID.a.shift === false);

finish();
