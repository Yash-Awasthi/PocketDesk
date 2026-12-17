/** Power Manager Extracted from orca (inspiration). */

import { spawn } from "child_process";

// --- Constants ---

const STATUS_STALE_AFTER_MS = 2 * 60 * 60 * 1000; // 2 hours

const AWAKE_MODES = ["off", "auto", "on"];

// --- Types ---

/**
 * @typedef {'off' | 'auto' | 'on'} AwakeMode
 * /
 */

/**
 * @typedef {Object} AgentStatus
 * @property {string} agentId
 * @property {'running' | 'idle' | 'stopped'} state
 * @property {number} receivedAt
 * /
 */

/**
 * @typedef {Object} PowerStatus
 * @property {AwakeMode} mode
 * @property {boolean} active
 * /
 */

// --- Platform Detection ---

function getPlatform() {
  const platform = process.platform;
  if (platform === "darwin") return "macos";
  if (platform === "linux") return "linux";
  if (platform === "win32") return "windows";
  return "unknown";
}

// --- Awake Assertions ---

class MacosAssertion {
  constructor(logger = console) {
    this.logger = logger;
    this.child = null;
  }

  // `caffeinate -is` holds a per-process sleep assertion (idle + system sleep);
  // unlike `pmset -a sleep 0` it never mutates the user's global power settings.
  start(reason) {
    if (this.child) return;
    try {
      const child = spawn("caffeinate", ["-is"], { stdio: "ignore" });
      this.child = child;
      child.on("error", (e) => {
        if (this.child === child) this.child = null;
        this.logger.warn(`[power] Failed to start caffeinate: ${e.message}`);
      });
      child.unref();
      this.logger.debug(`[power] macOS caffeinate started: ${reason}`);
    } catch (e) {
      this.logger.warn(`[power] Failed to start caffeinate: ${e.message}`);
      this.child = null;
    }
  }

  stop(reason) {
    if (!this.child) return;
    try {
      this.child.kill();
    } catch {}
    this.child = null;
    this.logger.debug(`[power] macOS caffeinate stopped: ${reason}`);
  }

  dispose() {
    this.stop("dispose");
  }
}

class LinuxAssertion {
  constructor(logger = console) {
    this.logger = logger;
    this.inhibited = false;
    this.child = null;
  }

  start(reason) {
    if (this.inhibited) return;
    try {
      // Detached: spawn reports a missing binary asynchronously, so the error handler restores bookkeeping.
      const child = spawn(
        "systemd-inhibit",
        ["--what=idle", "--who=PocketDesk", "--why=" + reason, "--mode=block"],
        { detached: true, stdio: "ignore", windowsHide: true },
      );
      this.child = child;
      child.on("error", (e) => {
        if (this.child === child) this.child = null;
        this.inhibited = false;
        this.logger.warn(`[power] Failed to inhibit Linux idle: ${e.message}`);
      });
      child.on("exit", () => {
        if (this.child === child) {
          this.child = null;
          this.inhibited = false;
        }
      });
      child.unref();
      this.inhibited = true;
      this.logger.debug(`[power] Linux idle inhibited: ${reason}`);
    } catch (e) {
      this.logger.warn(`[power] Failed to inhibit Linux idle: ${e.message}`);
    }
  }

  stop(reason) {
    if (!this.inhibited && !this.child) return;
    const child = this.child;
    this.child = null;
    this.inhibited = false;
    if (child) {
      try {
        child.kill();
      } catch {}
    }
    this.logger.debug(`[power] Linux idle uninhibited: ${reason}`);
  }

  dispose() {
    this.stop("dispose");
  }
}

class WindowsAssertion {
  constructor(logger = console) {
    this.logger = logger;
    this.child = null;
  }

  // Keep the machine awake with SetThreadExecutionState (ES_CONTINUOUS | ES_SYSTEM_REQUIRED) held by a
  // helper process.
  start(reason) {
    if (this.child) return;
    try {
      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class RHKeepAwake { [DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f); }'; " +
            "while($true) { [RHKeepAwake]::SetThreadExecutionState(2147483649); Start-Sleep -Seconds 60 }",
        ],
        { stdio: "ignore", windowsHide: true },
      );
      this.child = child;
      child.on("error", (e) => {
        if (this.child === child) this.child = null;
        this.logger.warn(`[power] Failed to start keep-awake helper: ${e.message}`);
      });
      child.on("exit", () => {
        if (this.child === child) this.child = null;
      });
      child.unref();
      this.logger.debug(`[power] Windows keep-awake helper started: ${reason}`);
    } catch (e) {
      this.logger.warn(`[power] Failed to start keep-awake helper: ${e.message}`);
      this.child = null;
    }
  }

  stop(reason) {
    if (!this.child) return;
    try {
      this.child.kill();
    } catch {}
    this.child = null;
    this.logger.debug(`[power] Windows keep-awake helper stopped: ${reason}`);
  }

  dispose() {
    this.stop("dispose");
  }
}

class NoopAssertion {
  start() {}
  stop() {}
  dispose() {}
}

// --- Power Manager ---

export class PowerManager {
  constructor(options = {}) {
    this.mode = options.mode || "auto";
    this.statuses = [];
    this.listeners = new Set();
    this.staleTimer = null;
    this.now = options.now || (() => Date.now());
    this.logger = options.logger || console;

    const platform = options.platform || getPlatform();
    if (platform === "macos") {
      this.assertion = new MacosAssertion(this.logger);
    } else if (platform === "linux") {
      this.assertion = new LinuxAssertion(this.logger);
    } else if (platform === "windows") {
      this.assertion = new WindowsAssertion(this.logger);
    } else {
      this.assertion = new NoopAssertion();
    }
  }

  setMode(mode) {
    if (!AWAKE_MODES.includes(mode)) {
      throw new Error(`Invalid mode: ${mode}. Must be one of: ${AWAKE_MODES.join(", ")}`);
    }
    if (this.mode === mode) return;
    this.mode = mode;
    this.refresh("settings-change");
  }

  setStatuses(statuses) {
    this.statuses = statuses.map((s) => ({ ...s }));
    this.refresh("status-change");
  }

  addStatus(status) {
    const existing = this.statuses.findIndex((s) => s.agentId === status.agentId);
    if (existing >= 0) {
      this.statuses[existing] = { ...status };
    } else {
      this.statuses.push({ ...status });
    }
    this.refresh("status-change");
  }

  removeStatus(agentId) {
    this.statuses = this.statuses.filter((s) => s.agentId !== agentId);
    this.refresh("status-change");
  }

  getStatus() {
    const runningCount = this.getEligibleRunningCount();
    return {
      mode: this.mode,
      active: this.mode === "on" || (this.mode === "auto" && runningCount > 0),
    };
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose() {
    this.clearStaleTimer();
    this.assertion.dispose();
  }

  // --- Private ---

  getEligibleRunningCount() {
    const now = this.now();
    return this.statuses.filter((s) => s.state === "running" && now - s.receivedAt < STATUS_STALE_AFTER_MS)
      .length;
  }

  refresh(reason) {
    this.scheduleStaleTimer();
    const runningCount = this.getEligibleRunningCount();
    const shouldBlock = this.mode === "on" || (this.mode === "auto" && runningCount > 0);

    if (shouldBlock) {
      this.assertion.start(reason);
    } else {
      this.assertion.stop(reason);
    }

    this.publishStatus(shouldBlock);
  }

  publishStatus(active) {
    const status = { mode: this.mode, active };
    for (const listener of this.listeners) {
      try {
        listener(status);
      } catch (e) {
        this.logger.warn(`[power] Listener error: ${e.message}`);
      }
    }
  }

  scheduleStaleTimer() {
    this.clearStaleTimer();
    this.staleTimer = setTimeout(() => this.refresh("stale-check"), STATUS_STALE_AFTER_MS);
  }

  clearStaleTimer() {
    if (this.staleTimer !== null) {
      clearTimeout(this.staleTimer);
      this.staleTimer = null;
    }
  }
}

// --- Helpers ---

export function normalizeAwakeMode(mode) {
  if (typeof mode !== "string") return "off";
  const normalized = mode.toLowerCase().trim();
  if (AWAKE_MODES.includes(normalized)) return normalized;
  return "off";
}

export function isStatusStale(status, now = Date.now()) {
  return now - status.receivedAt >= STATUS_STALE_AFTER_MS;
}

export default {
  PowerManager,
  normalizeAwakeMode,
  isStatusStale,
};
