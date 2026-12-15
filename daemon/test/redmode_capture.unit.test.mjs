// RedMode capture: the pure gate decision, and the helper fields the daemon reads to make it.
import fs from "node:fs";
import path from "node:path";
import { check, finish, REPO } from "./helpers.mjs";
import { autoGateCommand } from "../src/desktop/capture.js";

// 1. The gate decision.
const on = autoGateCommand(true, { blocked: "HackerRank", hwnd: 123, pid: 456 });
check("arms a gate for the blocked window", on?.op === "gate" && on.action === "on");
check("targets the window handle and process", on?.hwnd === 123 && on?.pid === 456);
check("null when RedMode is off", autoGateCommand(false, { blocked: "x", hwnd: 1, pid: 2 }) === null);
check("null when nothing is blocked", autoGateCommand(true, { blocked: "", hwnd: 1, pid: 2 }) === null);
check("null when there is no target", autoGateCommand(true, { blocked: "x" }) === null);

// 2. The helper's protected op has to report hwnd and pid, or the daemon cannot gate.
const src = fs.readFileSync(path.join(REPO, "daemon", "src", "desktop", "capture.js"), "utf8");
check("the protected op reports the hwnd", src.includes("hwnd=[RHD]::ForegroundHwnd()"));
check("the protected op reports the pid", src.includes("pid=[RHD]::ForegroundPid()"));

finish();
