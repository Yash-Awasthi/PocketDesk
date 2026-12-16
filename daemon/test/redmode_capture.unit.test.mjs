// RedMode capture: the pure gate decisions, and the helper fields the daemon reads to make them.
import fs from "node:fs";
import path from "node:path";
import { check, finish, REPO } from "./helpers.mjs";
import {
  autoGateCommand,
  gateCommands,
  gateFailureReason,
  coverTarget,
  coverChoice,
  monitorGateCommand,
} from "../src/desktop/capture.js";

// 1. The gate decision for the focused window.
const on = autoGateCommand(true, { blocked: "Protected app", hwnd: 123, pid: 456 });
check("arms a gate for the blocked window", on?.op === "gate" && on.action === "on");
check("targets the window handle and process", on?.hwnd === 123 && on?.pid === 456);
check("null when RedMode is off", autoGateCommand(false, { blocked: "x", hwnd: 1, pid: 2 }) === null);
check("null when nothing is blocked", autoGateCommand(true, { blocked: "", hwnd: 1, pid: 2 }) === null);
check("null when there is no target", autoGateCommand(true, { blocked: "x" }) === null);

// 1b. The app's own monitor is blinded in its addon, keyed by the app process.
const mon = monitorGateCommand(true, { hwnd: 123, pid: 456 });
check("arms the monitor gate for the app process", mon?.op === "monitorgate" && mon.action === "on");
check("targets the app process", mon?.pid === 456);
check("no monitor gate when RedMode is off", monitorGateCommand(false, { pid: 456 }) === null);
check("no monitor gate without a process", monitorGateCommand(true, { hwnd: 123 }) === null);
check("no monitor gate for a null window", monitorGateCommand(true, null) === null);

// 2. Every protected window on screen gets its own gate: the app keeps its hole while focus moves.
const two = gateCommands(true, [
  { hwnd: 10, pid: 20, title: "Protected app" },
  { hwnd: 11, pid: 20, title: "monitor" },
]);
check("gates each protected window", two.length === 2);
check("same process, different windows", two[0].hwnd === 10 && two[1].hwnd === 11);
check("no gates when RedMode is off", gateCommands(false, [{ hwnd: 10, pid: 20 }]).length === 0);
check("no gates for a bad list", gateCommands(true, null).length === 0);
check(
  "a window without a target is skipped",
  gateCommands(true, [{ title: "x" }, { hwnd: 10, pid: 20 }]).length === 1,
);
check(
  "a repeated window is gated once",
  gateCommands(true, [
    { hwnd: 10, pid: 20 },
    { hwnd: 10, pid: 20 },
  ]).length === 1,
);

// 3. A gate that fails has to say why, in words the viewer can act on.
check(
  "an admin-owned window names elevation",
  /administrator/.test(gateFailureReason("open_process_denied")),
);
check("a 32-bit window names the stub", /32-bit/.test(gateFailureReason("target_is_32bit")));
check("an unknown error is passed through", gateFailureReason("clear_failed") === "clear_failed");
check("an empty error still says something", gateFailureReason("") === "unknown error");

// 4. The helper has to report the holes and the focused window's hwnd/pid, or nothing can be gated.
const src = fs.readFileSync(path.join(REPO, "daemon", "src", "desktop", "capture.js"), "utf8");
check("the protected op reports the hwnd", src.includes("hwnd=[RHD]::ForegroundHwnd()"));
check("the protected op reports the pid", src.includes("pid=[RHD]::ForegroundPid()"));
check("the holes op lists protected windows", src.includes("[RHD]::HolesJson()"));
check("holes are visible windows with a capture affinity", src.includes("a != 1 && a != 0x11"));

// 5. The canary cover: a random-colour square in the top-left corner of the app's own screen captures.
check(
  "covers the protected app over a larger other app",
  coverTarget(true, [
    { hwnd: 1, process: "game", w: 3000, h: 2000 },
    { hwnd: 2, process: "RankApp", w: 800, h: 600 },
  ]) === 2,
);
check(
  "covers the main window, not a smaller sibling",
  coverTarget(true, [
    { hwnd: 1, process: "RankApp", w: 200, h: 200 },
    { hwnd: 2, process: "RankApp", w: 800, h: 600 },
  ]) === 2,
);
check(
  "covers the window that paints the canary, not a bigger test child window",
  coverTarget(true, [
    { hwnd: 1, process: "RankApp", title: "Rank Test", w: 1920, h: 1040 },
    { hwnd: 2, process: "RankApp", title: "Rank App", w: 1200, h: 800 },
  ]) === 2,
);
check("no cover when RedMode is off", coverTarget(false, [{ hwnd: 1 }]) === 0);
check("no cover for an empty list", coverTarget(true, []) === 0);
check("no cover for an entry without a handle", coverTarget(true, [{ title: "x" }]) === 0);

// 6. The find-vs-hole decision: a named app window wins, and a missing find never moves the cover
// onto a protected child window.
const bigHole = { hwnd: 7, process: "game", w: 3000, h: 2000 };
check("a found window wins over a larger hole", coverChoice(9, [bigHole], 0) === 9);
check(
  "a missing find keeps the window already covered",
  coverChoice(0, [{ hwnd: 5, process: "RankApp", title: "Rank Test", w: 40, h: 40 }], 9) === 9,
);
check("no find and nothing covered means no cover", coverChoice(0, [], 0) === 0);
check(
  "the first sweep falls back to the protected holes",
  coverChoice(0, [{ hwnd: 5, process: "RankApp", w: 800, h: 600 }], 0) === 5,
);

// 7. Exact helper-source contracts: pull one method out so a stray match elsewhere cannot pass.
function methodBody(name, next) {
  const at = src.indexOf(name);
  if (at < 0) return "";
  const end = next ? src.indexOf(next, at) : -1;
  return src.slice(at, end < 0 ? src.length : end);
}

const paint = methodBody("static IntPtr Paint(IntPtr h", "static bool EnsureThread");
check(
  "Paint answers WM_NCHITTEST with HTTRANSPARENT, so clicks reach the page",
  paint.includes("m == 0x0084") && paint.includes("(IntPtr)(-1)") && paint.includes("HTTRANSPARENT"),
);
check(
  "Paint still paints and suppresses the erase",
  paint.includes("m == 0x000F") && paint.includes("m == 0x0014"),
);

const run = methodBody(
  "public static string Run(string action, long parentHwnd)",
  "/** Header band above the title",
);
const off = run.slice(run.indexOf('action == "off"'), run.indexOf("parentHwnd == 0"));
check("the DESTROY message is WM_APP + 2", src.includes("const uint DESTROY = 0x8000 + 2"));
check("overlay off posts DESTROY to the cover thread", off.includes("PostThreadMessage(coverTid, DESTROY"));
check("overlay off never destroys the window from the main thread", !/DestroyWindow\s*\(/.test(run));
check("overlay off marks that a destroy is queued", off.includes("offPending = true"));
check(
  "a helper with no cover thread leaves nothing pending",
  off.includes("if (coverTid == 0) offPending = false"),
);
check("the pending flag is visible across threads", src.includes("static volatile bool offPending"));
check(
  "Run refuses to report a cover that is not there after a rebuild",
  run.includes(
    'if (cover == IntPtr.Zero || !IsCover(cover)) return Json(false, "error", Quoted("cover_not_created"));',
  ),
);

const destroy = methodBody("static void Destroy()", "static void OnEvent");
check(
  "the cover thread handles DESTROY by clearing the handle, target and owner",
  destroy.includes("IsWindow(cover)") &&
    destroy.includes("cover = IntPtr.Zero") &&
    destroy.includes("targetWin = IntPtr.Zero") &&
    destroy.includes("builtFor = IntPtr.Zero"),
);
check("destroying the cover clears the pending flag", destroy.includes("offPending = false"));

const rebuild = methodBody("static bool Rebuild(IntPtr parent, int size)", "static int Dpi");
const postAt = rebuild.indexOf("PostThreadMessage");
check(
  "a failed post drops the dead cover thread so the next Run starts a new one",
  postAt >= 0 && rebuild.indexOf("coverTid = 0; starting = false;") > postAt,
);
check("a stalled thread start is retried", src.includes("if (coverTid == 0) starting = false;"));

const build = methodBody("static void Build(IntPtr parent, int size)", "static IntPtr Paint");
const created = build.indexOf("CreateWindowExW");
check(
  "Build remembers the target and size as soon as the window exists",
  created >= 0 && build.indexOf("targetWin = parent") > created && build.indexOf("posSize = size") > created,
);
check(
  "Build only destroys one of its own covers",
  build.includes("if (IsCover(cover)) DestroyWindow(cover)"),
);

const keep = methodBody("static void KeepAbove()", "static bool IsCover");
check("KeepAbove requires the app to still own the cover", keep.includes("GetWindow(c, 4) != target"));
check(
  "KeepAbove resamples the colour before showing",
  keep.indexOf("Sample(target") >= 0 && keep.indexOf("Sample(target") < keep.indexOf("ShowWindow(c, 4)"),
);
check("KeepAbove sizes for the target's current DPI", keep.includes("int size = Size(Dpi(target))"));

// A page can change under a cover that is already up; a stale colour is a wrong patch in the mirror.
const shownAt = keep.indexOf("if (above && at) {");
const hiddenSampleAt = keep.indexOf("if (!shown) {", shownAt);
const cadence = keep.slice(shownAt, hiddenSampleAt);
check("KeepAbove counts its calls while the cover is up", src.includes("static int tick"));
check(
  "KeepAbove resamples every 25th call, about every 500 ms",
  hiddenSampleAt > shownAt && cadence.includes("++tick % 25 == 0"),
);
check("KeepAbove samples the neighbour colour of the page", cadence.includes("Sample(target, size)"));
check("KeepAbove repaints only when the colour changed", cadence.includes("sampled != colour"));
check(
  "KeepAbove repaints the whole cover on change",
  cadence.indexOf("colour = sampled") < cadence.indexOf("InvalidateRect(c, IntPtr.Zero, true)"),
);
check(
  "a hidden target still hides the cover without resampling",
  keep.includes("if (Hidden(target)) {") &&
    keep.includes("if (IsWindowVisible(c)) ShowWindow(c, 0);") &&
    keep.indexOf("if (Hidden(target)) {") < shownAt,
);

const hooks = methodBody("hookFg = SetWinEventHook", "lock (gate) { starting = false");
check("minimize start and end are both hooked", hooks.includes("0x0016") && hooks.includes("0x0017"));
check("window moves and resizes are hooked", hooks.includes("0x800B"));

check(
  "a fresh cover is recognised by its class, not a bare handle",
  src.includes("bool fresh = offPending || !IsCover(cover) || builtFor != target"),
);
check("the cover class name is compared exactly", src.includes('s.ToString() == "PocketDeskCover"'));
check("the helper can paint the corner", src.includes("public static class RHCover"));
check("the cover is big enough for 8..24 px at 1.6x zoom", src.includes("24.0 * 1.6"));
check("the cover is a topmost popup above the page", src.includes("EX_TOPMOST") && src.includes("WS_POPUP"));
check("the cover is owned by the app window", /WS_POPUP,[^;]*\bparent\b/.test(src));
check("the cover takes the colour just beside it", src.includes("static uint Sample"));

// The sample point is the header band above the title: the title/logo sits at mid-height and would be
// copied as a white glyph onto a header that is otherwise a solid colour.
const sampleAt = src.indexOf("static uint Sample");
const sample = sampleAt < 0 ? "" : src.slice(sampleAt, src.indexOf("\n  }", sampleAt));
const fallbackAt = sample.indexOf("if (pt.X >= cr.R - 2)");
const probe = fallbackAt < 0 ? sample : sample.slice(0, fallbackAt);
const fallback = fallbackAt < 0 ? "" : sample.slice(fallbackAt);
check("the cover colour is sampled in the header band above the title", probe.includes("pt.Y = 3"));
check("the cover colour is not sampled at the header centre", !probe.includes("pt.Y = size / 2"));
check(
  "a narrow client falls back to just below the cover",
  fallbackAt >= 0 && fallback.includes("pt.X = size / 2") && fallback.includes("pt.Y = size + 6"),
);
check("the overlay op drives the cover", src.includes("if ($op -eq 'overlay')"));
check("the find op locates the app after a restart", src.includes("[RHD]::FindJson($n)"));

// 8. Exact daemon-source contracts: the cover goes up before the slow gates, and a cover that never
// appears is reported instead of leaving a silent hole.
const sweep = methodBody("async _sweepProtected()", "watchProtected(on)");
const setAt = sweep.indexOf("this.coverHwnd = target");
const coverAt = sweep.indexOf("await this._cover()");
const gatesAt = sweep.indexOf("gateCommands(true, holes)");
check("the sweep sets the cover target, then calls _cover", setAt >= 0 && coverAt > setAt);
check("the cover goes up before the gate loop", coverAt >= 0 && gatesAt > coverAt);
check("the sweep keeps running with no viewer in RedMode", src.includes("on || this.redMode"));
check(
  "the sweep finds the app by name after its hole is cleared",
  src.includes('op: "find", process: "rank"'),
);

const cover = methodBody("async _cover() {", "_dropCover()");
check(
  "a cover that fails to appear is reported as a gate failure",
  cover.includes('_noteGate(this.coverHwnd, "canary cover"'),
);
const staleAt = cover.indexOf('r?.error === "stale_parent"');
const noteAt = cover.indexOf('_noteGate(this.coverHwnd, "canary cover"');
check(
  "a stale parent is resought without raising a gate failure",
  staleAt >= 0 && staleAt < noteAt && cover.slice(staleAt, noteAt).includes("this.coverHwnd = 0"),
);

// 9. plan1: the monitor gate rolls back. off restores the addon's import slots from the saved
// originals and verifies each; a repeated off is refused cleanly; teardown calls it.
const monOff = methodBody("static string Off(IntPtr p", "public static string Run(string action");
check(
  "the monitor gate has an off action that restores slots",
  monOff.includes("WritePointer(p, slots[i], orig)"),
);
check("off reads each restored slot back to prove it", monOff.includes("restore_verify"));
check("a repeated off with no saved page fails cleanly", monOff.includes("no saved originals for this pid"));
check("the stub page is remembered per pid for off", src.includes("Dictionary<uint, long> Pages"));
check("teardown drops the monitor gate", src.includes("this._dropMonitorGate()"));
check("dropping the gate runs monitorgate off", src.includes('action: "off", pid: this.monitorPid'));

// 10. plan2: the monitor gate re-patches on a new pid or window and resets when the window closes.
check(
  "the gate re-patches when the pid or window identity changes",
  src.includes("mg.pid !== this.monitorPid || found !== this.monitorHwnd"),
);
check(
  "a patched gate records the pid and the window",
  src.includes("this.monitorPid = mg.pid") && src.includes("this.monitorHwnd = found"),
);
check("a stale parent forgets the gate", src.includes("this._forgetMonitorGate()"));
check(
  "forgetting the gate clears the pid and window",
  src.includes("this.monitorPid = 0;") && src.includes("this.monitorHwnd = 0;"),
);

// 11. plan6: the gate picks its stub by the target's bitness instead of failing on 32-bit.
const gate = methodBody("public static class RHGate", "public static class RHMon");
check(
  "a 32-bit target gets the x86 stub, a 64-bit one the x64 stub",
  gate.includes("wow ? Stub32") && gate.includes("Stub(stub.ToInt64()"),
);
check("the bitness comes from IsWow64Process", gate.includes("IsWow64Process(p, out wow)"));
check("the x86 stub uses 4-byte pointer slots", gate.includes("ptrSize = wow ? 4 : 8"));
check("the x86 stub has its own call code", gate.includes("CallCode32"));
check("target_is_32bit survives as an x86 stub failure", gate.includes('"target_is_32bit"'));

// 12. plan3: the sweep obeys machine policy: AllowRemoteControl parks it and re-arms it when allowed.
const server = fs.readFileSync(path.join(REPO, "daemon", "src", "server.js"), "utf8");
check(
  "the sweep starts only when policy allows remote control",
  server.includes("currentPolicy().AllowRemoteControl.allowed !== false"),
);
check(
  "a policy change re-arms the sweep with the policy and the switch",
  server.includes("const armed = Boolean(on) && currentPolicy().AllowRemoteControl.allowed !== false") &&
    server.includes("desktop.watchProtected(armed)"),
);

finish();
