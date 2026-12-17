/** Shared daemon profile paths: RH_HOME relocates state; an absolute POCKETDESK_DATA wins. */
import os from "node:os";
import path from "node:path";

export function profileRoot() {
  return process.env.RH_HOME || path.join(os.homedir(), ".pocketdesk");
}

export function dataDir(fallback = ".pocketdesk") {
  const data = process.env.POCKETDESK_DATA || fallback;
  return path.isAbsolute(data) ? data : path.join(profileRoot(), data);
}
