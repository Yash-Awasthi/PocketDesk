/**
 * Desktop capture + input injection — the missing frame SOURCE for the rd_/vnc_ bridges (the
 * "AnyDesk-style" viewing/control the rd_ protocol always promised but never had a real backend for).
 */

export {
  PsHelper,
  MacHelper,
  MacVideoNative,
  DesktopController,
  gateFailureReason,
  coverTarget,
} from "./desktop/capture.js";
export { macMonitors, fromFraction, toFraction, centerFor, jpegRect } from "./desktop/topology.js";
