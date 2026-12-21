// Durable Object: one instance, one request at a time. Every check below
// reads and writes in a single turn, so two parallel requests can never both
// pass a limit that only has room for one. (The first version used Workers
// KV, which is eventually consistent and let parallel requests overshoot.)
//
// It owns three things:
//   1. the cost cap      - daily request counters (global, per key, per IP burst),
//   2. login throttling  - attempts per IP on POST /api/session,
//   3. A2A conversations - the last few turns per contextId, so an agent can
//                          ask a follow-up without resending the history.

// --- Cost cap -------------------------------------------------------------
// The model runs on the Workers AI free allocation (10,000 neurons a day,
// hard stop, no billing). One answer costs about 210-235 neurons, almost all
// of it the system prompt. 40 answers a day stays inside the allocation with
// a margin, so the cap below is the application-level half of the cost limit
// and the platform allocation is the half that cannot be bypassed.
export const GLOBAL_DAILY_LIMIT = 40;
export const PER_KEY_DAILY_LIMIT = 25;
export const IP_BURST_LIMIT = 8;
export const IP_BURST_WINDOW_MS = 60 * 1000;
const BUDGET_WARNING_RATIO = 0.8;

// --- Login throttling -----------------------------------------------------
export const LOGIN_ATTEMPT_LIMIT = 10;
export const LOGIN_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;

// --- A2A conversation memory ----------------------------------------------
export const CONTEXT_TTL_MS = 60 * 60 * 1000;
export const CONTEXT_MAX_MESSAGES = 6;
export const CONTEXT_MAX_COUNT = 200;
const CONTEXT_PREFIX = "ctx:";

const MAX_TRACKED_IPS = 500;

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function freshState() {
  return { date: todayUtc(), globalCount: 0, perKey: {}, ipWindows: {}, loginWindows: {} };
}

/** Returns a copy of `windows` without entries whose window has already closed. */
function withoutExpired(windows, windowMs, now) {
  return Object.fromEntries(Object.entries(windows).filter(([, w]) => now - w.windowStart <= windowMs));
}

export class RateLimiter {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.loaded = false;
    this.state = freshState();
  }

  async ensureLoaded() {
    if (this.loaded) return;
    const stored = await this.ctx.storage.get("state");
    if (stored) {
      // Pick only the fields this version uses, so a state object written by
      // an older deploy cannot break (or bloat) this one.
      this.state = {
        date: stored.date || todayUtc(),
        globalCount: stored.globalCount || 0,
        perKey: stored.perKey || {},
        ipWindows: stored.ipWindows || {},
        loginWindows: stored.loginWindows || {},
      };
    }
    this.loaded = true;
  }

  resetIfNewDay() {
    if (this.state.date !== todayUtc()) {
      this.state = { ...freshState(), loginWindows: this.state.loginWindows };
    }
  }

  async persist() {
    await this.ctx.storage.put("state", this.state);
  }

  /**
   * Fixed-window counter shared by the burst limit and the login limit.
   * Counts the attempt and returns whether it is still inside the limit.
   */
  hitWindow(field, id, limit, windowMs) {
    const now = Date.now();
    let windows = this.state[field];
    if (Object.keys(windows).length >= MAX_TRACKED_IPS) {
      windows = withoutExpired(windows, windowMs, now);
    }
    const current = windows[id];
    const active = current && now - current.windowStart <= windowMs ? current : { windowStart: now, count: 0 };
    const allowed = active.count < limit;
    const next = allowed ? { ...active, count: active.count + 1 } : active;
    this.state = { ...this.state, [field]: { ...windows, [id]: next } };
    return { allowed, retryAfterSeconds: Math.max(1, Math.ceil((active.windowStart + windowMs - now) / 1000)) };
  }

  checkAndIncrement({ keyId, ip }) {
    const limits = { globalLimit: GLOBAL_DAILY_LIMIT, keyLimit: PER_KEY_DAILY_LIMIT };
    const keyCount = this.state.perKey[keyId] || 0;
    const snapshot = () => ({ ...limits, globalCount: this.state.globalCount, keyCount: this.state.perKey[keyId] || 0 });

    // Daily limits are checked first and without side effects, so a caller
    // who is already out of budget does not also burn burst slots.
    if (keyCount >= PER_KEY_DAILY_LIMIT) return { allowed: false, reason: "key_daily_limit", ...snapshot() };
    if (this.state.globalCount >= GLOBAL_DAILY_LIMIT) return { allowed: false, reason: "global_daily_limit", ...snapshot() };

    const burst = this.hitWindow("ipWindows", ip, IP_BURST_LIMIT, IP_BURST_WINDOW_MS);
    if (!burst.allowed) {
      return { allowed: false, reason: "ip_burst", retryAfterSeconds: burst.retryAfterSeconds, ...snapshot() };
    }

    this.state = {
      ...this.state,
      globalCount: this.state.globalCount + 1,
      perKey: { ...this.state.perKey, [keyId]: keyCount + 1 },
    };

    if (this.state.globalCount / GLOBAL_DAILY_LIMIT >= BUDGET_WARNING_RATIO) {
      // Visible in Workers Logs (observability is on). No key material here:
      // keyId is a SHA-256 of the key.
      console.log(`BUDGET_WARNING ${this.state.globalCount}/${GLOBAL_DAILY_LIMIT} date=${this.state.date} keyId=${keyId.slice(0, 8)}`);
    }

    return { allowed: true, ...snapshot() };
  }

  async contextGet({ contextKey }) {
    const entry = await this.ctx.storage.get(CONTEXT_PREFIX + contextKey);
    if (!entry || Date.now() - entry.updatedAt > CONTEXT_TTL_MS) return { messages: [] };
    return { messages: entry.messages };
  }

  async contextAppend({ contextKey, messages }) {
    const storageKey = CONTEXT_PREFIX + contextKey;
    const now = Date.now();
    const existing = await this.ctx.storage.get(storageKey);
    const previous = existing && now - existing.updatedAt <= CONTEXT_TTL_MS ? existing.messages : [];

    if (!existing) {
      const all = await this.ctx.storage.list({ prefix: CONTEXT_PREFIX });
      if (all.size >= CONTEXT_MAX_COUNT) {
        await this.pruneContexts(now, all);
        const afterPrune = await this.ctx.storage.list({ prefix: CONTEXT_PREFIX });
        if (afterPrune.size >= CONTEXT_MAX_COUNT) return { stored: false };
      }
    }

    await this.ctx.storage.put(storageKey, {
      updatedAt: now,
      messages: [...previous, ...messages].slice(-CONTEXT_MAX_MESSAGES),
    });
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(now + CONTEXT_TTL_MS);
    }
    return { stored: true };
  }

  async pruneContexts(now, entries) {
    const expired = [...entries].filter(([, value]) => now - value.updatedAt > CONTEXT_TTL_MS).map(([key]) => key);
    if (expired.length) await this.ctx.storage.delete(expired);
    return entries.size - expired.length;
  }

  // Runs at most once per TTL: removes conversations nobody continued and
  // closed rate-limit windows, so stored state cannot grow without bound.
  async alarm() {
    await this.ensureLoaded();
    const now = Date.now();
    const remaining = await this.pruneContexts(now, await this.ctx.storage.list({ prefix: CONTEXT_PREFIX }));
    this.state = {
      ...this.state,
      ipWindows: withoutExpired(this.state.ipWindows, IP_BURST_WINDOW_MS, now),
      loginWindows: withoutExpired(this.state.loginWindows, LOGIN_ATTEMPT_WINDOW_MS, now),
    };
    await this.persist();
    if (remaining > 0) await this.ctx.storage.setAlarm(now + CONTEXT_TTL_MS);
  }

  async fetch(request) {
    await this.ensureLoaded();
    this.resetIfNewDay();

    let payload;
    try {
      payload = await request.json();
    } catch {
      return Response.json({ error: "invalid payload" }, { status: 400 });
    }

    switch (payload?.action) {
      case "check_and_increment": {
        const result = this.checkAndIncrement(payload);
        await this.persist();
        return Response.json(result);
      }
      case "login_attempt": {
        const result = this.hitWindow("loginWindows", payload.ip, LOGIN_ATTEMPT_LIMIT, LOGIN_ATTEMPT_WINDOW_MS);
        await this.persist();
        return Response.json(result);
      }
      case "context_get":
        return Response.json(await this.contextGet(payload));
      case "context_append":
        return Response.json(await this.contextAppend(payload));
      case "stats":
        return Response.json({
          date: this.state.date,
          globalCount: this.state.globalCount,
          globalLimit: GLOBAL_DAILY_LIMIT,
          keyLimit: PER_KEY_DAILY_LIMIT,
          perKey: this.state.perKey,
        });
      default:
        return Response.json({ error: "unknown action" }, { status: 400 });
    }
  }
}
