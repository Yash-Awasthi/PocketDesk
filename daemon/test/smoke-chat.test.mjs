import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import WebSocket from "ws";
import { waitForHealth } from "./helpers.mjs";

const TOKEN = "chattoken";

async function freePorts(n) {
  const servers = await Promise.all(
    Array.from(
      { length: n },
      () =>
        new Promise((resolve, reject) => {
          const s = net.createServer();
          s.once("error", reject);
          s.listen(0, "127.0.0.1", () => resolve(s));
        }),
    ),
  );
  const ports = servers.map((s) => s.address().port);
  await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
  return ports;
}

const [PORT, CLI_PORT, LOCAL_PORT, DAV_PORT, USB_PORT] = await freePorts(5);

// Real path as git reports it: macOS tmp sits behind a /var symlink, Windows CI tmp is an 8.3 short name.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rh-chat-")));
const agentJs = path.join(tmp, "fakeagent.js");
fs.writeFileSync(
  agentJs,
  `
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  const line = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
  line({ type: "system", subtype: "init" });
  const prompt = input.trim();
  if (!prompt) { line({ type: "result", is_error: true, result: "empty" }); return; }
  line({ type: "assistant", message: { content: [{ type: "text", text: "echo: " + prompt }] } });
  line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "dir" } }] } });
  line({ type: "result", is_error: false, result: "" });
});
`,
);
const agentResumeJs = path.join(tmp, "fakeresume.js");
fs.writeFileSync(
  agentResumeJs,
  `
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "resumed: " + input.trim() }] } }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: "" }) + "\\n");
});
`,
);

fs.writeFileSync(
  path.join(tmp, "fakechat.json"),
  JSON.stringify({
    id: "fakechat",
    name: "Fake Chat",
    adapter: "terminal",
    bin: "node",
    install: {},
    chat: { args: [agentJs], format: "claude-stream-json", resumeArgs: [agentResumeJs] },
  }),
);

const daemon = spawn(process.execPath, ["src/index.js"], {
  env: {
    ...process.env,
    RH_PORT: String(PORT),
    RH_CLI_PORT: String(CLI_PORT),
    RH_LOCAL_PORT: String(LOCAL_PORT),
    RH_DAV_PORT: String(DAV_PORT),
    RH_USB_PORT: String(USB_PORT),
    RH_TOKEN: TOKEN,
    RH_MANIFESTS: tmp,
    POCKETDESK_DATA: path.join(tmp, "data"),
    RH_HOME: path.join(tmp, "home"),
  },
  stdio: ["ignore", "pipe", "pipe"],
});
daemon.stderr.on("data", (d) => process.stderr.write("[daemon!] " + d));

let ws;
const failures = [];
function check(name, cond) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}`);
  if (!cond) failures.push(name);
}

const waiters = [];
const seen = []; // every message — next() must match these too, else fast
// senders lose the race against waiter re-registration
function next(pred, timeoutMs = 15000) {
  const hit = seen.find(pred);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout waiting for message")), timeoutMs);
    waiters.push({ pred, resolve, timer: t });
  });
}
function send(o) {
  ws.send(JSON.stringify(o));
}
async function collect(preds, timeoutMs = 15000) {
  // Resolves when every pred has matched at least once; returns array of first matches.
  const got = new Array(preds.length).fill(null);
  const deadline = Date.now() + timeoutMs;
  for (let idx = 0; got.some((g) => g === null);) {
    if (idx >= seen.length) {
      if (Date.now() > deadline) throw new Error("timeout collecting chat events");
      await new Promise((r) => setTimeout(r, 100));
      continue;
    }
    const m = seen[idx++];
    for (let i = 0; i < preds.length; i++) {
      if (got[i] === null && preds[i](m)) got[i] = m;
    }
  }
  return got;
}

async function run() {
  try {
    // The banner on stdout precedes the listeners; /health is only served by a listening server.
    await waitForHealth(PORT);
    ws = new WebSocket(`ws://localhost:${PORT}/ws`);
    await new Promise((res) => ws.on("open", res));
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      seen.push(m);
      const i = waiters.findIndex((w) => w.pred(m));
      if (i >= 0) {
        const [w] = waiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(m);
      }
    });

    send({ type: "hello", token: TOKEN });
    await next((m) => m.type === "welcome");

    send({ type: "detect" });
    const mans = await next((m) => m.type === "manifests");
    check(
      "fake chat tool detected",
      mans.items.some((i) => i.manifest.id === "fakechat" && i.installed),
    );

    send({ type: "chatsession", harness: "fakechat", cwd: tmp, prompt: "hello world" });
    const created = await next((m) => m.type === "created" || m.type === "error");
    check("chat session created", created.type === "created");
    const id = created.id;

    const [userEv, deltaEv, toolEv, doneEv] = await collect([
      (m) => m.type === "chatuser" && m.id === id,
      (m) => m.type === "chatdelta" && m.text?.includes("echo: hello world"),
      (m) => m.type === "chartool" && m.name === "Bash",
      (m) => m.type === "chatstate" && m.id === id && m.state === "idle",
    ]);
    check("prompt echoed to transcript", Boolean(userEv));
    check("stream-json parsed into assistant text", Boolean(deltaEv));
    check("tool_use surfaced as chartool", Boolean(toolEv));
    check("result flips state to idle", Boolean(doneEv));

    send({ type: "attach", id });
    // Session creation already sends a chatreplay, and it now carries the spawn's system line, so "not
    // empty" no longer distinguishes it from this one.
    const replay = await next(
      (m) =>
        m.type === "chatreplay" &&
        m.id === id &&
        m.items.some((i) => i.role === "user") &&
        m.items.some((i) => i.role === "tool"),
    );
    check("attach replays full transcript", replay.id === id && replay.items.length >= 4);

    send({ type: "chatmsg", id, text: "second turn" });
    const resumedDelta = await next(
      (m) => m.type === "chatdelta" && m.text?.includes("resumed: second turn"),
    );
    check("follow-up uses resume adapter", Boolean(resumedDelta));
    await next((m) => m.type === "chatstate" && m.state === "idle");

    send({ type: "detach", id });
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(repo);
    const git = (...a) => execFileSync("git", a, { cwd: repo });
    git("init", "-q");
    fs.writeFileSync(path.join(repo, "a.txt"), "x");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
    send({ type: "chatsession", harness: "fakechat", cwd: repo, worktree: true });
    const wt = await next(
      (m) =>
        (m.type === "created" && m.cwd?.includes("repo-")) ||
        (m.type === "error" && /git|worktree/.test(m.message)),
    );
    check(
      "a chat can start in its own worktree",
      wt.type === "created" &&
        wt.cwd === path.join(tmp, "repo-fakechat") &&
        fs.existsSync(path.join(wt.cwd, "a.txt")),
    );
    send({ type: "chatsession", harness: "fakechat", cwd: path.join(tmp, "missing"), prompt: "hi" });
    const bad = await next(
      (m) =>
        (m.type === "created" && m.cwd?.endsWith("missing")) ||
        (m.type === "error" && /folder/.test(m.message)),
    );
    check("a chat in a missing folder says so", bad.type === "error" && /folder not found/.test(bad.message));
    ws.close();
  } catch (e) {
    console.error("SMOKE ERROR:", e.message);
    failures.push(e.message);
  } finally {
    daemon.kill();
    await new Promise((r) => (daemon.exitCode === null ? daemon.once("exit", r) : r()));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
await run();
console.log(failures.length ? `\n${failures.length} FAILURE(S)` : "\nALL PASS");
process.exit(failures.length ? 1 : 0);
