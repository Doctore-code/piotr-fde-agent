// Durable Object: single-threaded per instance, so all reads+writes below are
// naturally atomic with respect to concurrent requests hitting the same instance.
// This replaces the earlier KV-based counters, which were only eventually
// consistent and allowed concurrent requests to race past the daily budget.

// 3 evaluator keys x 20/day each must each be independently guaranteed their
// full allowance, so the global cap has to be at least 3 * PER_KEY_DAILY_LIMIT.
const PER_KEY_DAILY_LIMIT = 20;
const EVALUATOR_RESERVED_DAILY_LIMIT = 60; // 3 * PER_KEY_DAILY_LIMIT, untouched by public traffic

// Found in review: before this, /api/access handed out one of the SAME 3
// evaluator keys to anyone who loaded the web page, so random visitors
// could burn through the evaluator's own daily allowance before they ever
// tried it themselves. Fix: self-service web traffic gets its own key
// (DEMO_API_KEY_PUBLIC) with its own, separate, smaller daily budget, so it
// can never eat into the reserved evaluator capacity above.
export const PUBLIC_KEY_DAILY_LIMIT = 15;
export const GLOBAL_DAILY_LIMIT = EVALUATOR_RESERVED_DAILY_LIMIT + PUBLIC_KEY_DAILY_LIMIT;
const IP_BURST_LIMIT = 8;
const IP_BURST_WINDOW_MS = 60 * 1000;
const BUDGET_WARNING_RATIO = 0.8; // log a warning on every request once global usage is at/above 80% of the daily cap (not deduped to a single "first crossing" log)

// Separate, much tighter limit for self-service access-token issuance
// (GET /api/access): this only hands out one of the existing demo keys so a
// visitor never has to copy-paste a secret, but it must not become a way to
// bypass the per-IP burst limit above by just re-requesting a "fresh" key.
const ACCESS_ISSUE_IP_LIMIT = 5;
const ACCESS_ISSUE_WINDOW_MS = 60 * 60 * 1000;

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

export class RateLimiter {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.loaded = false;
    this.state = {
      date: todayUtc(),
      globalCount: 0,
      perKey: {}, // keyId -> count
      ipWindows: {}, // ip -> { windowStart, count }
      accessIssueWindows: {}, // ip -> { windowStart, count }, independent of the daily reset below
    };
  }

  async ensureLoaded() {
    if (this.loaded) return;
    const stored = await this.ctx.storage.get("state");
    if (stored) {
      // Backfill fields added after this DO instance may have already
      // persisted a state object from an older deploy - without this,
      // issue_access throws on an existing-today instance that predates it.
      this.state = { ipWindows: {}, accessIssueWindows: {}, ...stored };
    }
    this.loaded = true;
    this.maybeResetForNewDay();
  }

  maybeResetForNewDay() {
    const today = todayUtc();
    if (this.state.date !== today) {
      this.state = {
        date: today,
        globalCount: 0,
        perKey: {},
        ipWindows: this.state.ipWindows || {},
        accessIssueWindows: this.state.accessIssueWindows || {},
      };
    }
  }

  async persist() {
    await this.ctx.storage.put("state", this.state);
  }

  async fetch(request) {
    await this.ensureLoaded();
    this.maybeResetForNewDay();

    const { action, keyId, ip, keyLimit } = await request.json();
    const effectiveKeyLimit = keyLimit || PER_KEY_DAILY_LIMIT;

    if (action === "check_and_increment") {
      // IP burst check (sliding-ish fixed window, reset after IP_BURST_WINDOW_MS)
      const now = Date.now();
      const win = this.state.ipWindows[ip] || { windowStart: now, count: 0 };
      if (now - win.windowStart > IP_BURST_WINDOW_MS) {
        win.windowStart = now;
        win.count = 0;
      }
      if (win.count >= IP_BURST_LIMIT) {
        return Response.json({
          allowed: false,
          reason: "ip_burst",
          globalCount: this.state.globalCount,
          globalLimit: GLOBAL_DAILY_LIMIT,
        });
      }

      const keyCount = this.state.perKey[keyId] || 0;
      if (keyCount >= effectiveKeyLimit) {
        return Response.json({
          allowed: false,
          reason: "key_daily_limit",
          keyCount,
          keyLimit: effectiveKeyLimit,
          globalCount: this.state.globalCount,
          globalLimit: GLOBAL_DAILY_LIMIT,
        });
      }

      if (this.state.globalCount >= GLOBAL_DAILY_LIMIT) {
        return Response.json({
          allowed: false,
          reason: "global_daily_limit",
          globalCount: this.state.globalCount,
          globalLimit: GLOBAL_DAILY_LIMIT,
        });
      }

      // All checks passed: commit the increments atomically (single-threaded DO).
      win.count += 1;
      this.state.ipWindows[ip] = win;
      this.state.perKey[keyId] = keyCount + 1;
      this.state.globalCount += 1;
      await this.persist();

      // Cost/budget guardrail: this is just a log line a human watches in
      // Cloudflare Worker Logs, not a wired-up alerting system - good enough
      // for a low-volume demo deployment, documented as such in the report.
      // Logs on EVERY request once usage is at/above the threshold (not just
      // the first time it's crossed) - simplest possible behavior, and fine
      // at this request volume.
      if (this.state.globalCount / GLOBAL_DAILY_LIMIT >= BUDGET_WARNING_RATIO) {
        console.log(
          `BUDGET_WARNING global daily usage ${this.state.globalCount}/${GLOBAL_DAILY_LIMIT} ` +
            `(${Math.round((this.state.globalCount / GLOBAL_DAILY_LIMIT) * 100)}%) date=${this.state.date} keyId=${keyId}`
        );
      }

      return Response.json({
        allowed: true,
        globalCount: this.state.globalCount,
        globalLimit: GLOBAL_DAILY_LIMIT,
        keyCount: this.state.perKey[keyId],
        keyLimit: effectiveKeyLimit,
      });
    }

    if (action === "issue_access") {
      const now = Date.now();
      const win = this.state.accessIssueWindows[ip] || { windowStart: now, count: 0 };
      if (now - win.windowStart > ACCESS_ISSUE_WINDOW_MS) {
        win.windowStart = now;
        win.count = 0;
      }
      if (win.count >= ACCESS_ISSUE_IP_LIMIT) {
        return Response.json({ allowed: false, reason: "access_issue_burst" });
      }
      win.count += 1;
      this.state.accessIssueWindows[ip] = win;
      await this.persist();
      return Response.json({ allowed: true });
    }

    if (action === "stats") {
      return Response.json({
        date: this.state.date,
        globalCount: this.state.globalCount,
        globalLimit: GLOBAL_DAILY_LIMIT,
        perKey: this.state.perKey,
      });
    }

    return Response.json({ error: "unknown action" }, { status: 400 });
  }
}
