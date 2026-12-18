// The Windows install leaves nothing on screen: Start Menu entry only, and the SYSTEM daemon
// named for Task Manager. Read statically, since CI cannot run the installer.
import fs from "node:fs";
import path from "node:path";
import { check, finish, REPO } from "./helpers.mjs";

const install = fs.readFileSync(path.join(REPO, "daemon", "scripts", "install-service.ps1"), "utf8");
const rootInstall = fs.readFileSync(path.join(REPO, "install.ps1"), "utf8");
const consoleCs = fs.readFileSync(
  path.join(REPO, "daemon", "scripts", "console", "PocketDeskConsole.cs"),
  "utf8",
);
const launcherCs = fs.readFileSync(path.join(REPO, "daemon", "scripts", "PocketDeskLauncher.cs"), "utf8");

// A param block constrains its variables to the declared type, and PowerShell names are case-insensitive:
// `[switch]$Protected` plus a later `$protected = "C:\..."` makes the switch receive a string and the...
const shadowed = (src) =>
  [...src.matchAll(/\[switch\]\$(\w+)/gi)]
    .map((m) => m[1])
    .filter((name) => new RegExp("\\$" + name + "\\s*=", "i").test(src));
check("the daemon installer never assigns over a switch parameter", shadowed(install).length === 0);
check("the root installer never assigns over a switch parameter", shadowed(rootInstall).length === 0);
// The daemon refuses to start without VERSION beside its own tree, and neither install keeps the
// checkout layout, so each copied tree carries the file with it.
check(
  "the app install copies VERSION beside the daemon tree",
  rootInstall.includes('Copy-Item (Join-Path $srcRoot "VERSION")'),
);
check(
  "the protected and SYSTEM copies carry VERSION",
  [...install.matchAll(/Copy-Item \(Join-Path \(Split-Path -Parent \$DaemonDir\) "VERSION"\)/g)].length === 2,
);

check("no shortcut is created on the desktop", !/CreateShortcut\([^)]*Desktop/.test(install));
check(
  "a Start Menu shortcut is created",
  /CreateShortcut\(\(Join-Path \(\[Environment\]::GetFolderPath\("Programs"\)\)/.test(install),
);
check(
  "an older desktop shortcut is removed",
  /Remove-Item \(Join-Path \(\[Environment\]::GetFolderPath\("Desktop"\)\) "PocketDesk.lnk"\)/.test(install),
);
check(
  "the SYSTEM daemon gets its own exe name",
  install.includes("PocketDeskConsoleDaemon.exe") && consoleCs.includes("PocketDeskConsoleDaemon.exe"),
);
// Elevated is the default (required to control elevated windows); -Unelevated is the explicit
// opt-out and registers an ordinary per-user task anyone can stop.
const DEFAULT = install.slice(install.indexOf("# Unelevated install"));
check(
  "the installer offers -Unelevated as an explicit opt-out",
  install.includes("$Unelevated") && install.includes("-not $Unelevated"),
);
check("the unelevated opt-out registers an unelevated per-user task", DEFAULT.includes("-RunLevel Limited"));
check(
  "the unelevated opt-out never asks for elevation",
  !/-Verb RunAs/.test(DEFAULT) && !/-RunLevel Highest/.test(DEFAULT),
);
// A crash may restart the task; a deliberate stop ends the task with a success code, so it is
// not a failure and the task stays down until the user starts it again.
const settingsOf = (region) =>
  region.match(/[$]settings\s*=\s*New-ScheduledTaskSettingsSet[^\r\n]*(?:\r?\n\s+-\w[^\r\n]*)*/g) || [];
const defaultSettings = settingsOf(DEFAULT);
const defaultCode = DEFAULT.replace(/^\s*#.*$/gm, "");
check(
  "a crash restarts the unelevated task: the failure-only restart policy is registered",
  defaultSettings.length === 1 &&
    defaultSettings[0].includes("-RestartCount 3") &&
    defaultSettings[0].includes("-RestartInterval (New-TimeSpan -Minutes 1)"),
);
check(
  "the unelevated task arms no explicit-stop restart: no idle or boot restart, no restart on a stop path",
  !/RestartOnIdle|RestartOnBoot/i.test(install) &&
    !/-RestartCount/.test(DEFAULT.replace(defaultSettings[0], "")) &&
    !/(Stop-ScheduledTask|schtasks \/End)[\s\S]{0,300}?-RestartCount/.test(defaultCode),
);
check(
  "the registered settings restart on failure only (RestartOnFailure), never on idle or at boot",
  settingsOf(install).length === 3 &&
    settingsOf(install).every(
      (s) => s.includes("-RestartCount 3") && s.includes("-RestartInterval (New-TimeSpan -Minutes 1)"),
    ),
);
check(
  "the elevated default warns that it cannot be stopped by ordinary programs",
  /cannot be stopped by ordinary programs/i.test(install),
);
check(
  "the launcher reads the protected marker, so only an elevated install elevates",
  launcherCs.includes("IsProtectedInstall") &&
    launcherCs.includes('Path.Combine(ExeDir, "PocketDesk.ini")') &&
    /if \(!IsProtectedInstall\) \{ StartDaemonDetached\(\); return true; \}/.test(launcherCs) &&
    /Verb = "runas"/.test(launcherCs) &&
    /catch \(Win32Exception\) \{ return false; \}/.test(launcherCs),
);
check(
  "installers ask a running daemon to stop before killing it",
  ["install.ps1", "uninstall.ps1", path.join("daemon", "scripts", "install-service.ps1")].every((f) =>
    fs.readFileSync(path.join(REPO, f), "utf8").includes("127.0.0.1:4679/shutdown"),
  ),
);
check("the SYSTEM daemon leaves CLI port 4679 to the user daemon", /RH_CLI_PORT=(?!4679)\d+/.test(consoleCs));
// The default install lives in Program Files and runs elevated; the -Unelevated one runs from the
// user's own folder and needs no admin rights at all.
check(
  "the protected launcher runs from an admin-only Program Files copy",
  /\$protectDir = Join-Path \$env:ProgramFiles/.test(install) &&
    install.includes('New-ScheduledTaskAction -Execute $exe -Argument "--supervise"'),
);
check(
  "the launcher never takes node or ffmpeg from PATH",
  !/: "node"/.test(launcherCs) && launcherCs.includes('Path.Combine(ExeDir, "ffmpeg", "ffmpeg.exe")'),
);
check("the launcher drops NODE_* variables before starting node", launcherCs.includes('StartsWith("NODE_"'));
check(
  "the console install takes ownership of ProgramData\\PocketDesk",
  install.includes('icacls $pdRoot /setowner "*S-1-5-32-544"'),
);
// The pairing URL carries the master token, so it only goes to a listener proven to be this install.
check(
  "the launcher checks the daemon's certificate before opening pairing",
  launcherCs.includes("if (tls && !IsOurDaemon(port)) return;"),
);
check(
  "install.ps1 opens pairing through the launcher",
  !/Start-Process "\$\{scheme\}:\/\/localhost/.test(fs.readFileSync(path.join(REPO, "install.ps1"), "utf8")),
);

// What an uninstall must take with it, and the one thing it must ask about first.
const uninstall = fs.readFileSync(path.join(REPO, "uninstall.ps1"), "utf8");
const serviceUninstall = fs.readFileSync(
  path.join(REPO, "daemon", "scripts", "uninstall-service.ps1"),
  "utf8",
);
const clippyDirs = [
  'Join-Path $env:ProgramData "PocketDesk\\clippy"',
  'Join-Path $env:USERPROFILE ".pocketdesk\\clippy"',
  'Join-Path $env:ProgramData "PocketDesk\\console\\clippy"',
  'Join-Path $env:LOCALAPPDATA "PocketDesk\\clippy"',
];
const beforeRemoveData = uninstall.slice(0, uninstall.indexOf("if ($removeData)"));
const afterRemoveData = uninstall.slice(uninstall.indexOf("if ($removeData)"));
const beforePurge = serviceUninstall.slice(0, serviceUninstall.indexOf("if ($Purge"));
const afterPurge = serviceUninstall.slice(serviceUninstall.indexOf("if ($Purge"));
check("uninstall removes the autostart task", /Unregister-ScheduledTask -TaskName \$task/.test(uninstall));
check(
  "uninstall removes the Start Menu shortcut",
  /GetFolderPath\("Programs"\)/.test(uninstall) && /PocketDesk\.lnk/.test(uninstall),
);
check(
  "uninstall removes the firewall rule",
  /Remove-NetFirewallRule -DisplayName "PocketDesk \(daemon\)"/.test(uninstall),
);
check("uninstall removes the machine policy file", /policy\.json/.test(uninstall));
check(
  "uninstall asks before deleting settings and paired phones",
  /Read-Host/.test(uninstall) && /\$KeepData/.test(uninstall) && /\$removeData = \$answer/.test(uninstall),
);
check(
  "the data folder is deleted only in the confirmed branch",
  uninstall
    .slice(0, uninstall.indexOf("if ($removeData)"))
    .indexOf('Join-Path $env:USERPROFILE ".pocketdesk"') < 0 &&
    uninstall
      .slice(uninstall.indexOf("if ($removeData)"))
      .includes('Join-Path $env:USERPROFILE ".pocketdesk"'),
);
check(
  "uninstall always deletes Clippy captures and history, even when settings are kept",
  beforeRemoveData.includes("foreach ($clippyData") &&
    clippyDirs.every((d) => beforeRemoveData.includes(d)) &&
    !afterRemoveData.includes("foreach ($clippyData"),
);
check(
  "the console install checks who holds port 8766",
  install.includes("(Get-Process -Id $listener.OwningProcess).Path -ne"),
);
// Clippy ships with PocketDesk: registered at install, removed with the uninstaller, no separate module.
check(
  "the installer registers the bundled Clippy recorder task",
  /Register-ClippyTask/.test(install) &&
    /daemon\\clippy\\clippy\.exe/.test(install) &&
    install.includes('Register-ScheduledTask -TaskName "Clippy"'),
);
check(
  "uninstall stops and removes the Clippy task and process",
  /schtasks \/End \/TN "Clippy"/.test(uninstall) &&
    /Unregister-ScheduledTask -TaskName "Clippy"|"Clippy"/.test(uninstall) &&
    /Get-Process clippy/.test(uninstall),
);
check(
  "the service uninstaller removes the Clippy task and always deletes its data",
  /schtasks \/Delete \/F \/TN "Clippy"/.test(serviceUninstall) &&
    /Get-Process clippy/.test(serviceUninstall) &&
    beforePurge.includes("foreach ($clippyData") &&
    clippyDirs.every((d) => beforePurge.includes(d)) &&
    !afterPurge.includes("foreach ($clippyData"),
);
check(
  "the launcher keeps no main window",
  !/new Form\(|ShowDialog\(/.test(launcherCs) && launcherCs.includes("CreateNoWindow = true"),
);

// No tray, no icon and no logon notice: the logon task starts the daemon in the background and the
// local settings page is the only entry point.
const NOTIFY_ICON = "Notify" + "Icon";
const BALLOON_TIP = "Balloon" + "Tip";
const LOGON_NOTICE = "PocketDesk is " + "running";
const SKIP = new Set(["node_modules", ".git", "build", ".gradle", ".idea", "app"]);
function textFiles(dir, skip, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!skip.has(e.name)) textFiles(full, skip, out);
    } else if (/\.(md|mjs|cjs|js|json|ps1|cs|sh|cmd|bat|ini|txt|xml|yml|yaml|desktop|plist)$/i.test(e.name)) {
      out.push(full);
    }
  }
  return out;
}
const filesWith = (root, skip, needle) =>
  textFiles(root, skip).filter((f) => fs.readFileSync(f, "utf8").includes(needle));
const SCRIPTS = new Set(["node_modules"]);
check(
  "no tray program is left in the scripts tree",
  !fs.existsSync(path.join(REPO, "daemon", "scripts", "PocketDeskTray.cs")),
);
check(
  "the install compiles one windowless launcher, with no tray source",
  !install.includes("PocketDeskTray") && !/Windows\.Forms/.test(install),
);
check(
  "both logon tasks run the headless supervisor, with no tray host",
  (install.match(/-Argument "--supervise"/g) || []).length === 2 && !install.includes("--daemon"),
);
check(
  "the supervisor holds the daemon and exits with its code",
  /--supervise/.test(launcherCs) &&
    launcherCs.includes("Process.Start(psi)") &&
    launcherCs.includes("daemon.WaitForExit()") &&
    launcherCs.includes("Environment.Exit(daemon.ExitCode)") &&
    launcherCs.includes("AssignProcessToJobObject"),
);
check(
  "the launcher uses no window toolkit",
  !/System\.Windows\.Forms|System\.Drawing|Application\.Run/.test(launcherCs),
);
check(
  "no tray notification icon is constructed anywhere under daemon/",
  filesWith(path.join(REPO, "daemon"), SCRIPTS, NOTIFY_ICON).length === 0,
);
check(
  "no balloon notice call exists anywhere under daemon/",
  filesWith(path.join(REPO, "daemon"), SCRIPTS, BALLOON_TIP).length === 0,
);
check(
  "the one-time logon notice text is gone from every shipped file",
  filesWith(REPO, SKIP, LOGON_NOTICE).length === 0,
);

// macOS and Linux follow the same rule: a hidden service, an app entry that opens the settings page.
const sh = fs.readFileSync(path.join(REPO, "install.sh"), "utf8");
const scripts = path.join(REPO, "daemon", "scripts");
check(
  "macOS has no menu-bar tray",
  !fs.existsSync(path.join(scripts, "mac", "PocketDeskTray.swift")) && !/swiftc/.test(sh),
);
check(
  "macOS runs the daemon as a LaunchAgent",
  /<string>__NODE__<\/string><string>src\/index.js<\/string>/.test(
    fs.readFileSync(path.join(scripts, "mac", "com.pocketdesk.daemon.plist"), "utf8"),
  ),
);
check(
  "Linux adds an app-menu entry that opens pairing",
  /Exec="__BIN__" pair/.test(fs.readFileSync(path.join(scripts, "linux", "pocketdesk.desktop"), "utf8")),
);
check(
  "services get the installing shell's PATH",
  sh.includes("s#__PATH__#$SVC_PATH#") &&
    fs.readFileSync(path.join(scripts, "linux", "pocketdesk.service"), "utf8").includes("PATH=__PATH__"),
);
check(
  "the program never clones into the config dir",
  /APP_DIR="\$RH_HOME\/app"/.test(sh) && !sh.includes("heads/main"),
);

// One home variable across the Unix installer, service templates, CLI wrapper and uninstaller.
const unixCli = fs.readFileSync(path.join(scripts, "unix", "pocketdesk"), "utf8");
const unixUninstall = fs.readFileSync(path.join(REPO, "uninstall.sh"), "utf8");
const unixSwitch = fs.readFileSync(path.join(REPO, "pocketdesk.sh"), "utf8");
const linuxService = fs.readFileSync(path.join(scripts, "linux", "pocketdesk.service"), "utf8");
const macPlist = fs.readFileSync(path.join(scripts, "mac", "com.pocketdesk.daemon.plist"), "utf8");
check(
  "Unix scripts use RH_HOME as the one home variable and only fall back to the old names",
  [sh, unixCli, unixUninstall, unixSwitch].every(
    (s) => s.includes("RH_HOME") && !/(^|\n)\s*(POCKETDESK_(DIR|HOME|DAEMON_DIR))=/.test(s),
  ) &&
    sh.includes("${POCKETDESK_DIR:-") &&
    unixUninstall.includes("${POCKETDESK_DIR:-") &&
    unixSwitch.includes("${POCKETDESK_DIR:-") &&
    unixCli.includes("${POCKETDESK_HOME:-") &&
    unixCli.includes("${POCKETDESK_DAEMON_DIR:-"),
);
check(
  "install.sh rejects --dir without a value with a clear error",
  /--dir\)[\s\S]{0,220}--dir needs a directory path/.test(sh),
);
check(
  "the Unix service and LaunchAgent pass RH_HOME",
  sh.includes("s#__RH_HOME__#$RH_HOME#") &&
    linuxService.includes("RH_HOME=__RH_HOME__") &&
    macPlist.includes("<key>RH_HOME</key><string>__RH_HOME__</string>"),
);
check("the Unix CLI wrapper exports RH_HOME to the daemon", unixCli.includes("export RH_HOME"));
finish();
