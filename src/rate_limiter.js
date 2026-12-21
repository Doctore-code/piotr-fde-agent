// Durable Object: one instance, one request at a time. Every check below
// reads and writes in a single turn, so two parallel requests can never both
// pass a limit that only has room for one. (Workers KV was not used for
// this: it is eventually consistent, so parallel requests could overshoot.)
//
// It owns three things:
//   1. the cost cap      - a daily budget in neurons (the unit Workers AI
//                          bills in) plus request counters (global, per key,
//                          per IP burst),
//   2. login throttling  - attempts per IP on POST /api/session,
//   3. A2A conversations - the last few turns per contextId, so an agent can
//                          ask a follow-up without resending the history.

// --- Cost cap -------------------------------------------------------------
// The model runs on the Workers AI free allocation: 10,000 neurons a day per
// account; on the Workers Free plan further calls fail with an error and
// nothing is billed. The app keeps its own, lower budget so it stops before
// the platform has to:
//   - before a model call, core.js reserves an upper bound of what the call
//     can cost; the call is refused when the reservation does not fit,
//   - after the call, the reservation is replaced with the cost the platform
//     reported.
// So a request is admitted only while everything spent plus everything in
// flight still fits in DAILY_NEURON_BUDGET. (A call that costs more than its
// reservation can still take the counter above it; the platform's own limit
// is the final wall.) The request counters below are abuse limits; the
// neuron budget is the cost limit.
export const DAILY_NEURON_BUDGET = 9_500;
export const GLOBAL_DAILY_LIMIT = 60;
export const PER_KEY_DAILY_LIMIT = 40;
// Wide enough for a recruiter's agent that sends a whole question set back to
// back (the known evaluation set is 15 questions); the daily limits above and
// the neuron budget are what bound the spend.
export const IP_BURST_LIMIT = 20;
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
  return { date: todayUtc(), globalCount: 0, perKey: {}, neurons: 0, ipWindows: {}, loginWindows: {} };
}

/** Returns a copy of `windows` without entries whose window has already closed. */
function withoutExpired(windows, windowMs, now) {
  return Object.fromEntries(Object.entries(windows).filter(([, w]) => now - w.windowStart <= windowMs));
}

const isText = (value) => typeof value === "string" && value.length > 0;
const isAmount = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

// What each action needs. A payload that does not match is answered with 400
// and changes nothing, so a bug in a caller cannot corrupt the counters.
const PAYLOAD_IS_VALID = {
  check_and_increment: (p) => isText(p.keyId) && isText(p.ip) && (p.reserveNeurons === undefined || isAmount(p.reserveNeurons)),
  reserve_neurons: (p) => isAmount(p.amount) && p.amount > 0,
  settle_neurons: (p) => isText(p.date) && isAmount(p.reserved) && isAmount(p.actual),
  login_attempt: (p) => isText(p.ip),
  context_get: (p) => isText(p.contextKey),
  context_append: (p) => isText(p.contextKey) && Array.isArray(p.messages),
  stats: () => true,
};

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
        neurons: isAmount(stored.neurons) ? stored.neurons : 0,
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

  neuronSnapshot() {
    return { date: this.state.date, neuronsUsed: this.state.neurons, neuronBudget: DAILY_NEURON_BUDGET };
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

  /**
   * Admits one request: counts it and, when a model call will follow,
   * reserves `reserveNeurons` for it. A request that needs no model call
   * (a refused injection attempt) passes 0 and is only counted.
   */
  checkAndIncrement({ keyId, ip, reserveNeurons = 0 }) {
    const limits = { globalLimit: GLOBAL_DAILY_LIMIT, keyLimit: PER_KEY_DAILY_LIMIT };
    const keyCount = this.state.perKey[keyId] || 0;
    const snapshot = () => ({ ...limits, globalCount: this.state.globalCount, keyCount: this.state.perKey[keyId] || 0, ...this.neuronSnapshot() });

    // Daily limits are checked first and without side effects, so a caller
    // who is already out of budget does not also burn burst slots.
    if (keyCount >= PER_KEY_DAILY_LIMIT) return { allowed: false, reason: "key_daily_limit", ...snapshot() };
    if (this.state.globalCount >= GLOBAL_DAILY_LIMIT) return { allowed: false, reason: "global_daily_limit", ...snapshot() };
    if (reserveNeurons > 0 && this.state.neurons + reserveNeurons > DAILY_NEURON_BUDGET) {
      return { allowed: false, reason: "neuron_budget", ...snapshot() };
    }

    const burst = this.hitWindow("ipWindows", ip, IP_BURST_LIMIT, IP_BURST_WINDOW_MS);
    if (!burst.allowed) {
      return { allowed: false, reason: "ip_burst", retryAfterSeconds: burst.retryAfterSeconds, ...snapshot() };
    }

    this.state = {
      ...this.state,
      globalCount: this.state.globalCount + 1,
      perKey: { ...this.state.perKey, [keyId]: keyCount + 1 },
      neurons: this.state.neurons + reserveNeurons,
    };

    const requestRatio = this.state.globalCount / GLOBAL_DAILY_LIMIT;
    const neuronRatio = this.state.neurons / DAILY_NEURON_BUDGET;
    if (Math.max(requestRatio, neuronRatio) >= BUDGET_WARNING_RATIO) {
      // Visible in Workers Logs (observability is on). No key material here:
      // keyId is a SHA-256 of the key.
      console.log(
        `BUDGET_WARNING requests=${this.state.globalCount}/${GLOBAL_DAILY_LIMIT} neurons=${Math.ceil(this.state.neurons)}/${DAILY_NEURON_BUDGET} date=${this.state.date} keyId=${keyId.slice(0, 8)}`
      );
    }

    return { allowed: true, ...snapshot() };
  }

  /** A second model call inside one request (the fallback) needs its own reservation. */
  reserveNeurons({ amount }) {
    if (this.state.neurons + amount > DAILY_NEURON_BUDGET) {
      return { allowed: false, reason: "neuron_budget", ...this.neuronSnapshot() };
    }
    this.state = { ...this.state, neurons: this.state.neurons + amount };
    return { allowed: true, ...this.neuronSnapshot() };
  }

  /**
   * Replaces a reservation with what the call really cost. If the UTC day
   * changed in between, the reservation went with yesterday's counters, so
   * only the real cost is added to today's.
   */
  settleNeurons({ date, reserved, actual }) {
    if (actual > reserved) {
      // The reservation is meant to be an upper bound. If this ever shows up,
      // the price table in core.js is out of date.
      console.log(`NEURON_ESTIMATE_EXCEEDED reserved=${reserved} actual=${actual}`);
    }
    const sameDay = date === this.state.date;
    const neurons = Math.max(0, this.state.neurons + actual - (sameDay ? reserved : 0));
    this.state = { ...this.state, neurons };
    return this.neuronSnapshot();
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

    const isValid = payload && typeof payload === "object" && Object.hasOwn(PAYLOAD_IS_VALID, payload.action) ? PAYLOAD_IS_VALID[payload.action] : null;
    if (!isValid) return Response.json({ error: "unknown action" }, { status: 400 });
    if (!isValid(payload)) return Response.json({ error: "invalid payload" }, { status: 400 });

    switch (payload.action) {
      case "check_and_increment": {
        const result = this.checkAndIncrement(payload);
        await this.persist();
        return Response.json(result);
      }
      case "reserve_neurons": {
        const result = this.reserveNeurons(payload);
        await this.persist();
        return Response.json(result);
      }
      case "settle_neurons": {
        const result = this.settleNeurons(payload);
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
          globalCount: this.state.globalCount,
          globalLimit: GLOBAL_DAILY_LIMIT,
          keyLimit: PER_KEY_DAILY_LIMIT,
          perKey: this.state.perKey,
          ...this.neuronSnapshot(),
        });
      default:
        return Response.json({ error: "unknown action" }, { status: 400 });
    }
  }
}
