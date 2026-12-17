import fs from "node:fs";

// Temp file + rename: a crash mid-write leaves the old file intact, never a truncated one.
export function writeFileAtomic(file, data, options) {
  const tmp = `${file}.tmp-${process.pid}`;
  let opts = options;
  if (!opts?.mode) {
    try {
      const st = fs.statSync(file);
      if (st.isFile()) opts = { ...opts, mode: st.mode & 0o777 };
    } catch {}
  }
  try {
    fs.writeFileSync(tmp, data, opts);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
