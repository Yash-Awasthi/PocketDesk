// RedMode capture: the pure gate decisions, and the helper fields the daemon reads to make them.
import fs from "node:fs";
import path from "node:path";
import { check, finish, REPO } from "./helpers.mjs";
import { autoGateCommand, gateCommands, gateFailureReason } from "../src/desktop/capture.js";

// 1. The gate decision for the focused window.
const on = autoGateCommand(true, { blocked: "HackerRank", hwnd: 123, pid: 456 });
check("arms a gate for the blocked window", on?.op === "gate" && on.action === "on");
check("targets the window handle and process", on?.hwnd === 123 && on?.pid === 456);
check("null when RedMode is off", autoGateCommand(false, { blocked: "x", hwnd: 1, pid: 2 }) === null);
check("null when nothing is blocked", autoGateCommand(true, { blocked: "", hwnd: 1, pid: 2 }) === null);
check("null when there is no target", autoGateCommand(true, { blocked: "x" }) === null);

// 2. Every protected window on screen gets its own gate: the app keeps its hole while focus moves.
const two = gateCommands(true, [
  { hwnd: 10, pid: 20, title: "HackerRank" },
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
check("an admin-owned window names elevation", /administrator/.test(gateFailureReason("open_process_denied")));
check("a 32-bit window names the stub", /32-bit/.test(gateFailureReason("target_is_32bit")));
check("an unknown error is passed through", gateFailureReason("clear_failed") === "clear_failed");
check("an empty error still says something", gateFailureReason("") === "unknown error");

// 4. The helper has to report the holes and the focused window's hwnd/pid, or nothing can be gated.
const src = fs.readFileSync(path.join(REPO, "daemon", "src", "desktop", "capture.js"), "utf8");
check("the protected op reports the hwnd", src.includes("hwnd=[RHD]::ForegroundHwnd()"));
check("the protected op reports the pid", src.includes("pid=[RHD]::ForegroundPid()"));
check("the holes op lists protected windows", src.includes('[RHD]::HolesJson()'));
check("holes are visible windows with a capture affinity", src.includes("a != 1 && a != 0x11"));

finish();
