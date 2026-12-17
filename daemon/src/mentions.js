/**
 * Mentions — @file mention expansion in prompts.
 * @path token that resolves to an existing plain file on the PC is replaced by
 * an inlined fenced block with the file's content, so the phone can reference
 * PC-side files without uploading them.
 *
 * Security: only plain files under the user's home, temp root or the chat's
 * own folder are read; size is capped per mention and in total.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MAX_PER_MENTION = 64 * 1024;
const MAX_TOTAL = 256 * 1024;
const MAX_MENTIONS = 16;

const MENTION_RE = /(?:^|\s)@((?:[A-Za-z]:)?[^\s@]+)/g;

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const within = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

function expandToken(raw, base) {
  let p = raw.replace(/^"|"$/g, "");
  if (p.startsWith("~/") || p.startsWith("~\\")) p = path.join(os.homedir(), p.slice(2));
  else if (!path.isAbsolute(p)) p = path.resolve(base, p);
  return path.resolve(p);
}

/** Expand @mentions in `text`. */
export function expand(text, cwd) {
  const input = String(text ?? "");
  const base = cwd && String(cwd).trim() ? path.resolve(String(cwd)) : os.homedir();
  const matches = [...input.matchAll(MENTION_RE)].slice(0, MAX_MENTIONS);
  if (!matches.length) return { text: input, mentions: [] };

  const allowed = [real(os.homedir()), real(os.tmpdir()), real(process.cwd())];
  const baseR = real(base);
  const roots = allowed.some((root) => within(baseR, root)) ? [...allowed, baseR] : allowed;
  let total = 0;
  const mentions = [];
  let out = "";
  let last = 0;
  for (const match of matches) {
    const token = match[1];
    const at = match.index + match[0].lastIndexOf("@");
    const end = at + 1 + token.length;
    out += input.slice(last, at);
    last = end;
    let abs = expandToken(token, base);
    const entry = { token, path: abs, ok: false, bytes: 0 };
    try {
      const checked = real(abs);
      if (!roots.some((root) => within(checked, root))) throw new Error("not allowed");
      abs = checked;
      entry.path = abs;
      const st = fs.statSync(abs);
      if (
        st.isFile() &&
        st.size <= MAX_PER_MENTION &&
        total + Math.min(st.size, MAX_PER_MENTION) <= MAX_TOTAL
      ) {
        const content = fs.readFileSync(abs, "utf8");
        out += `@${token}\n\`\`\`\n${content}\n\`\`\``;
        entry.ok = true;
        entry.bytes = content.length;
        total += content.length;
      } else if (st.isFile()) {
        entry.error =
          st.size > MAX_PER_MENTION
            ? `file too large (${st.size} > ${MAX_PER_MENTION})`
            : "mention budget exceeded";
        out += input.slice(at, end);
      } else {
        entry.error = "not a plain file";
        out += input.slice(at, end);
      }
    } catch {
      entry.error = "not found";
      out += input.slice(at, end);
    }
    mentions.push(entry);
  }
  out += input.slice(last);
  return { text: out, mentions };
}
