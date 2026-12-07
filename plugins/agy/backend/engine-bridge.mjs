const DEFAULT_ENGINE_URL = 'http://127.0.0.1:8787';
const DEFAULT_TIMEOUT_MS = 1200;
const MAX_EVENTS = 100;
const MAX_EVENT_BYTES = 48 * 1024;

export function isLoopbackHostname(hostname) {
  const h = String(hostname ?? '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
}

export function normalizeLoopbackEngineUrl(raw) {
  const value = String(raw ?? '').trim() || DEFAULT_ENGINE_URL;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (!isLoopbackHostname(url.hostname)) return null;
  return url.origin;
}

function normalizeLiveEvent(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const base = {
    seq: Number(ev.seq ?? 0),
    ts: Number(ev.ts ?? 0),
    sessionId: String(ev.sessionId ?? ''),
    type: String(ev.type ?? ''),
  };
  if (ev.payload && typeof ev.payload === 'object' && !Array.isArray(ev.payload)) {
    return { ...ev.payload, ...base };
  }
  return { ...ev, ...base };
}

function capEvents(events) {
  const out = [];
  let bytes = 2;
  for (const ev of events) {
    if (out.length >= MAX_EVENTS) break;
    const norm = normalizeLiveEvent(ev);
    if (!norm) continue;
    const len = Buffer.byteLength(JSON.stringify(norm), 'utf8') + 1;
    if (bytes + len > MAX_EVENT_BYTES) break;
    bytes += len;
    out.push(norm);
  }
  return out;
}

async function fetchJsonWithTimeout(url, timeoutMs, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function probeLiveStatus(engineUrl, { lastSec = 60, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  const origin = normalizeLoopbackEngineUrl(engineUrl) ?? DEFAULT_ENGINE_URL;
  const [health, eventsRes] = await Promise.all([
    fetchJsonWithTimeout(`${origin}/health`, timeoutMs, fetchImpl),
    fetchJsonWithTimeout(`${origin}/api/live/events?since=0`, timeoutMs, fetchImpl),
  ]);

  if (!health || health.ok === false) {
    return {
      ok: true,
      engineUrl: origin,
      engineOnline: false,
      activeSessions: 0,
      providers: null,
      recentEvents: [],
      hint: 'LiveDub 实时引擎未运行（可运行 `npm start` 启动 127.0.0.1:8787）；离线学习/笔记/闪卡功能不受影响。',
    };
  }

  const now = Date.now();
  const cutoff = now - Math.max(1, Number(lastSec) || 60) * 1000;
  const rawEvents = Array.isArray(eventsRes?.events) ? eventsRes.events : [];
  const filtered = rawEvents
    .filter((ev) => !Number.isFinite(Number(ev?.ts)) || Number(ev.ts) >= cutoff)
    .sort((a, b) => Number(a?.seq ?? 0) - Number(b?.seq ?? 0));

  const recentEvents = capEvents(filtered);
  const latestSeq = Number(
    eventsRes?.seq ?? eventsRes?.latestSeq ?? recentEvents[recentEvents.length - 1]?.seq ?? 0,
  );
  const activeSessions = Number(eventsRes?.sessions ?? eventsRes?.activeSessions ?? health?.sessions ?? 0);

  return {
    ok: true,
    engineUrl: origin,
    engineOnline: true,
    version: health.version ?? '0.7.0',
    activeSessions,
    providers: health.providers ?? null,
    latestSeq,
    recentEvents,
  };
}

export async function pollLiveEvents(engineUrl, { sinceSeq = 0, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  const origin = normalizeLoopbackEngineUrl(engineUrl) ?? DEFAULT_ENGINE_URL;
  const safeSince = Math.max(0, Math.floor(Number(sinceSeq) || 0));
  const [health, eventsRes] = await Promise.all([
    fetchJsonWithTimeout(`${origin}/health`, timeoutMs, fetchImpl),
    fetchJsonWithTimeout(`${origin}/api/live/events?since=${safeSince}`, timeoutMs, fetchImpl),
  ]);

  if (!health || health.ok === false) {
    return {
      ok: true,
      online: false,
      latestSeq: safeSince,
      activeSessions: 0,
      events: [],
    };
  }

  const rawEvents = Array.isArray(eventsRes?.events) ? eventsRes.events : [];
  const sorted = rawEvents
    .filter((ev) => Number(ev?.seq ?? 0) > safeSince)
    .sort((a, b) => Number(a?.seq ?? 0) - Number(b?.seq ?? 0));
  const events = capEvents(sorted);
  const maxEventSeq = events.length > 0 ? events[events.length - 1].seq : safeSince;
  const latestSeq = Number(eventsRes?.seq ?? eventsRes?.latestSeq ?? maxEventSeq);
  const activeSessions = Number(eventsRes?.sessions ?? eventsRes?.activeSessions ?? health?.sessions ?? 0);

  return {
    ok: true,
    online: true,
    latestSeq: Math.max(safeSince, latestSeq),
    activeSessions,
    providers: health.providers ?? null,
    events,
  };
}
