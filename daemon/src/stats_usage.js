/** Usage Stats — cost/token dashboards from agent stream events. */

const MAX_POINTS = 500;
const MAX_SESSIONS = 500;

const usage = new Map(); // sessionId -> { inputTokens, outputTokens, cacheReadTokens, cacheCreateTokens, costUsd, turns, lastUpdated, history:[{t, in, out, cost}] }

export function record(sessionId, u) {
  if (!sessionId) return;
  const key = String(sessionId);
  if (!usage.has(key) && usage.size >= MAX_SESSIONS) usage.delete(usage.keys().next().value);
  const entry = usage.get(key) ?? {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreateTokens: 0,
    costUsd: 0,
    turns: 0,
    lastUpdated: 0,
    history: [],
  };
  const num = (v) => {
    const n = Number(v ?? 0);
    return Number.isFinite(n) ? n : 0;
  };
  const inTok = num(u?.input_tokens ?? u?.inputTokens);
  const outTok = num(u?.output_tokens ?? u?.outputTokens);
  const cacheRead = num(u?.cache_read_input_tokens ?? u?.cacheReadTokens);
  const cacheCreate = num(u?.cache_creation_input_tokens ?? u?.cacheCreateTokens);
  const cost = num(u?.total_cost_usd ?? u?.costUsd);
  if (!inTok && !outTok && !cost && !cacheRead && !cacheCreate) return;
  entry.inputTokens += inTok;
  entry.outputTokens += outTok;
  entry.cacheReadTokens += cacheRead;
  entry.cacheCreateTokens += cacheCreate;
  entry.costUsd += cost;
  entry.turns += 1;
  entry.lastUpdated = Date.now();
  entry.history.push({ t: entry.lastUpdated, in: inTok, out: outTok, cost });
  if (entry.history.length > MAX_POINTS) entry.history.shift();
  usage.delete(key);
  usage.set(key, entry);
}

export function get(sessionId) {
  const e = usage.get(String(sessionId));
  if (!e) return null;
  const { history, ...rest } = e;
  return { ...rest, points: history.slice(-50) };
}

export function list() {
  return [...usage.entries()].map(([sessionId, e]) => ({
    sessionId,
    inputTokens: e.inputTokens,
    outputTokens: e.outputTokens,
    cacheReadTokens: e.cacheReadTokens,
    cacheCreateTokens: e.cacheCreateTokens,
    costUsd: Number(e.costUsd.toFixed(6)),
    turns: e.turns,
    lastUpdated: e.lastUpdated,
  }));
}

export function totals() {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheCreateTokens = 0;
  let costUsd = 0;
  for (const e of usage.values()) {
    inputTokens += e.inputTokens;
    outputTokens += e.outputTokens;
    cacheReadTokens += e.cacheReadTokens;
    cacheCreateTokens += e.cacheCreateTokens;
    costUsd += e.costUsd;
  }
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreateTokens,
    costUsd: Number(costUsd.toFixed(6)),
    sessions: usage.size,
  };
}
