/** Prompt Queue — queued follow-ups for busy chats. */

const MAX_PER_CHAT = 50;
const MAX_CHATS = 500;

const queues = new Map(); // chatId -> [{ id, text, enqueuedAt }]
let nextId = 1;

export function enqueue(chatId, text) {
  const key = String(chatId);
  let q = queues.get(key);
  if (!q && queues.size >= MAX_CHATS) queues.delete(queues.keys().next().value);
  q ??= [];
  queues.delete(key);
  queues.set(key, q);
  if (q.length >= MAX_PER_CHAT) {
    return { ok: false, error: `queue full (${MAX_PER_CHAT} prompts)` };
  }
  const item = { id: "q" + nextId++, text: String(text), enqueuedAt: Date.now() };
  q.push(item);
  return { ok: true, item };
}

export function list(chatId) {
  return [...(queues.get(String(chatId)) ?? [])];
}

/** Pop the oldest prompt (drain target). */
export function dequeue(chatId) {
  const key = String(chatId);
  const q = queues.get(key);
  if (!q || !q.length) return null;
  const item = q.shift();
  if (!q.length) queues.delete(key);
  return item;
}

export function remove(chatId, promptId) {
  const key = String(chatId);
  const q = queues.get(key);
  if (!q) return false;
  const idx = q.findIndex((p) => p.id === promptId);
  if (idx < 0) return false;
  q.splice(idx, 1);
  if (!q.length) queues.delete(key);
  return true;
}
