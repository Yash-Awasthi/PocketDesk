// A forced daemon kill or crash skips graceful shutdown, so the launcher and the SYSTEM console
// supervisor must stop the bundled Clippy recorder before they exit or relaunch the daemon.
// Read statically, since CI cannot run these Windows binaries.
import fs from "node:fs";
import path from "node:path";
import { check, finish, REPO } from "./helpers.mjs";

const launcherCs = fs.readFileSync(path.join(REPO, "daemon", "scripts", "PocketDeskLauncher.cs"), "utf8");
const consoleCs = fs.readFileSync(
  path.join(REPO, "daemon", "scripts", "console", "PocketDeskConsole.cs"),
  "utf8",
);

for (const [name, src] of [
  ["launcher", launcherCs],
  ["console", consoleCs],
]) {
  check(`${name} ends the Clippy scheduled task`, /schtasks\.exe[\s\S]{0,100}\/End \/TN Clippy/.test(src));
  check(
    `${name} kills a running Clippy recorder process`,
    /taskkill\.exe[\s\S]{0,100}\/IM clippy\.exe \/F/.test(src),
  );
  check(
    `${name} runs cleanup hidden with a bounded wait and no thrown errors`,
    src.includes("CreateNoWindow = true") &&
      src.includes("UseShellExecute = false") &&
      src.includes("ProcessWindowStyle.Hidden") &&
      /WaitForExit\(\d+\)/.test(src) &&
      src.includes("Environment.SpecialFolder.System") &&
      src.includes("StopClippy();"),
  );
}

const waitAt = launcherCs.indexOf("daemon.WaitForExit()");
const stopAt = launcherCs.indexOf("StopClippy();");
const exitAt = launcherCs.indexOf("Environment.Exit(daemon.ExitCode)");
check(
  "launcher stops Clippy after the daemon exits and before exiting with its code",
  waitAt >= 0 && stopAt > waitAt && exitAt > stopAt,
);
check(
  "launcher still puts the daemon in a kill-on-close job",
  launcherCs.includes("AssignProcessToJobObject") && launcherCs.includes("KillOnSupervisorExit(daemon)"),
);

const loop = consoleCs.slice(consoleCs.indexOf("while (true)"), consoleCs.indexOf("static void Kill"));
check(
  "console stops Clippy when its daemon child exits or changes session, before relaunching",
  /Kill\(ref child\);\s*(?:if \([^)]*\) )?StopClippy\(\);/.test(loop) &&
    loop.indexOf("StopClippy()") < loop.indexOf("Launch("),
);
check(
  "console stops Clippy when the active console session disappears with a child",
  /if \(sess == INVALID_SESSION\)\s*\{\s*if \(child != IntPtr\.Zero\) \{ Kill\(ref child\); StopClippy\(\); \}/.test(
    consoleCs,
  ),
);
check(
  "console keeps normal process-exit shutdown unchanged",
  /ProcessExit \+= \(s, e\) => Kill\(ref child\);/.test(consoleCs),
);

finish();
