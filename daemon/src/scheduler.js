/** Run Scheduler — scheduled runs / auto-continue loops / cron from chat. */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { writeFileAtomic } from "./atomic_write.js";
import { dataDir } from "./profile.js";

const STORE = path.join(dataDir(), "schedules.json");

const MAX_RUNS = 200;
const MIN_INTERVAL_MS = 5_000;

let jobs = [];
let timer = null;
let fireFn = null; // async ({ job, runAt }) — injected by server.js

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE, "utf8"));
    jobs = Array.isArray(parsed) ? parsed : [];
  } catch {
    jobs = [];
  }
}

function save() {
  try {
    fs.mkdirSync(path.dirname(STORE), { recursive: true });
    writeFileAtomic(STORE, JSON.stringify(jobs.slice(-MAX_RUNS), null, 2));
  } catch {}
}

function persist() {
  save();
}

export function init(fire) {
  fireFn = fire;
  load();
  // Drop one-shot jobs that fired while the daemon was down; reset running ones.
  const now = Date.now();
  jobs = jobs.filter((j) => j.kind !== "once" || j.nextRunAt > now || (j.runCount ?? 0) === 0);
  for (const j of jobs) j.running = false;
  save();
  if (!timer) {
    timer = setInterval(sweep, 1_000);
    timer.unref?.();
  }
  return jobs.length;
}

export function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

function sweep() {
  const now = Date.now();
  for (const j of [...jobs]) {
    if (j.paused || j.running) continue;
    if (j.nextRunAt <= now) {
      j.running = true;
      j.lastRunAt = now;
      j.runCount = (j.runCount ?? 0) + 1;
      const isFinal = j.kind === "once" || (j.maxRuns > 0 && j.runCount >= j.maxRuns);
      if (isFinal) {
        j.done = true;
      } else {
        j.nextRunAt = now + Math.max(MIN_INTERVAL_MS, Number(j.intervalMs) || MIN_INTERVAL_MS);
      }
      persist();
      Promise.resolve()
        .then(() => fireFn?.({ job: j }))
        .catch(() => {})
        .then((result) => {
          if (result === false) {
            if (isFinal) j.done = false;
            j.runCount = Math.max(0, (j.runCount ?? 1) - 1);
            j.nextRunAt =
              Date.now() + Math.min(5000, Math.max(MIN_INTERVAL_MS, Number(j.intervalMs) || MIN_INTERVAL_MS));
          }
        })
        .finally(() => {
          j.running = false;
          if (j.done) jobs = jobs.filter((x) => x.id !== j.id);
          persist();
        });
    }
  }
}

/** kind: "interval" (every intervalMs), "once" (after delayMs), "count" (intervalMs, maxRuns times). */
export function schedule({ chatId, text, kind = "interval", intervalMs, delayMs, maxRuns = 0 }) {
  const k = ["interval", "once", "count"].includes(kind) ? kind : "interval";
  const now = Date.now();
  const delayMs_ = Math.max(0, Number(delayMs) || 0);
  const intervalMs_ = Math.max(MIN_INTERVAL_MS, Number(intervalMs) || MIN_INTERVAL_MS);
  const job = {
    id: "job_" + crypto.randomBytes(6).toString("hex"),
    chatId: String(chatId ?? ""),
    text: String(text ?? ""),
    kind: k,
    intervalMs: intervalMs_,
    delayMs: delayMs_,
    maxRuns: Math.max(0, Number(maxRuns) || 0),
    runCount: 0,
    paused: false,
    done: false,
    running: false,
    createdAt: now,
    nextRunAt: k === "once" ? now + delayMs_ : now + intervalMs_,
  };
  while (jobs.length >= MAX_RUNS) {
    const doneIdx = jobs.findIndex((j) => j.done);
    jobs.splice(doneIdx >= 0 ? doneIdx : 0, 1);
  }
  jobs.push(job);
  persist();
  return job;
}

export function list() {
  return jobs.map((j) => ({ ...j }));
}

export function get(id) {
  return jobs.find((j) => j.id === id) ?? null;
}

export function pause(id) {
  const j = get(id);
  if (!j) return null;
  j.paused = true;
  persist();
  return j;
}

export function resume(id) {
  const j = get(id);
  if (!j) return null;
  j.paused = false;
  j.nextRunAt =
    Date.now() +
    (j.kind === "once"
      ? Math.max(0, Number(j.delayMs) || 0)
      : Math.max(MIN_INTERVAL_MS, Number(j.intervalMs) || MIN_INTERVAL_MS));
  persist();
  return j;
}

export function cancel(id) {
  const before = jobs.length;
  jobs = jobs.filter((j) => j.id !== id);
  persist();
  return jobs.length < before;
}

/** Test hook: force the sweep without waiting for the timer. */
export function sweepNow() {
  sweep();
}
