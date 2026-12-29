// When a resident wakes (specbook-008). A pure function of the resident's recent sessions, its unread
// inbox and the clock, so every rule is testable without a database or a harness.
//
// Rules, in order:
//   running            one session per resident at a time
//   disabled           an agent with enabled = false never wakes on its own
//   backoff            the latest sessions failed on the provider (503, 429, network): wait
//                      base · 2^(n-1) (capped) after the last one; these sessions do not count
//   stuck              `stuckAfter` counted sessions in a row failed (error or timeout): no automatic
//                      wake until a human wakes it by hand and a session succeeds
//   max wakes per day  counted sessions started since 00:00 UTC
//   inbox              an unread human event (agent-authored events such as reviews wait for the next wake) newer than the last handled session: wake once the oldest
//                      such event is `debounceMs` old (events arriving meanwhile join that session)
//   daily              no session started since today's tick (`dailyAtUtc`)
//   cooldown           at least `cooldownMs` between the end of one session and the next start
// A provider failure or an interrupted session (server restart) never counts against the day or
// the stuck streak: the guards are against runaway loops, not against bad luck upstream.

export type FailureClass = "provider" | "refusal" | "timeout" | "error" | "interrupted" | "stopped";

export interface SessionSummary {
  started_at: Date;
  finished_at: Date | null;
  status: "running" | "succeeded" | "failed" | "timeout" | "stopped";
  /** Only for finished, unsuccessful sessions. */
  failure?: FailureClass | null;
  trigger?: string;
}

export interface ScheduleConfig {
  debounceMs: number;
  cooldownMs: number;
  maxWakesPerDay: number;
  stuckAfter: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** "HH:MM" in UTC; null turns the daily tick off. */
  dailyAtUtc: string | null;
}

export const DEFAULT_SCHEDULE: ScheduleConfig = {
  debounceMs: 10 * 60_000,
  cooldownMs: 10 * 60_000,
  maxWakesPerDay: 12,
  stuckAfter: 3,
  backoffBaseMs: 10 * 60_000,
  backoffMaxMs: 4 * 3600_000,
  dailyAtUtc: "01:00", // 09:00 Asia/Shanghai
};

export interface ResidentState {
  enabled: boolean;
  /** Newest first. */
  sessions: SessionSummary[];
  /** created_at of unread inbox events. */
  unread: Date[];
}

export type WakeReason = "inbox" | "daily" | "manual";

export type ResidentStatus = "running" | "disabled" | "stuck" | "backoff" | "capped" | "idle";

export interface Decision {
  wake: boolean;
  reason?: WakeReason;
  /** Why it does not wake now (or the state it is in). */
  status: ResidentStatus;
  detail: string;
  /** The earliest time the decision may change on its own (null: only on a new event or a human). */
  next_at: Date | null;
  counted_today: number;
  stuck: boolean;
  backoff_until: Date | null;
}

/** Sessions that count against the day and the stuck streak. */
export function counts(s: SessionSummary): boolean {
  if (s.status === "running") return true;
  if (s.status === "succeeded") return true;
  return s.failure !== "provider" && s.failure !== "interrupted";
}

function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export function dailyTickAt(now: Date, at: string): Date {
  const m = /^(\d{1,2}):(\d{2})$/.exec(at);
  if (!m) throw new Error(`dailyAtUtc must be HH:MM, got ${at}`);
  const d = utcDayStart(now);
  d.setUTCHours(Number(m[1]), Number(m[2]));
  return d;
}

/** The streak of provider failures at the head of the list, and the backoff it implies. */
export function backoffUntil(sessions: SessionSummary[], cfg: ScheduleConfig): Date | null {
  let n = 0;
  for (const s of sessions) {
    if (s.status === "running") break;
    if (s.failure === "interrupted") continue;
    if (s.status !== "succeeded" && s.failure === "provider") n++;
    else break;
  }
  if (!n) return null;
  const last = sessions.find((s) => s.failure === "provider")!;
  const wait = Math.min(cfg.backoffBaseMs * 2 ** (n - 1), cfg.backoffMaxMs);
  return new Date((last.finished_at ?? last.started_at).getTime() + wait);
}

/**
 * Stuck: the latest `stuckAfter` counted sessions all failed. A manual wake is how a human retries;
 * a success ends the streak.
 */
export function isStuck(sessions: SessionSummary[], cfg: ScheduleConfig): boolean {
  let n = 0;
  for (const s of sessions) {
    if (s.status === "running" || !counts(s)) continue;
    if (s.status === "succeeded") return false;
    n++;
    if (n >= cfg.stuckAfter) return true;
  }
  return false;
}

export function decide(state: ResidentState, now: Date, cfg: ScheduleConfig = DEFAULT_SCHEDULE): Decision {
  const dayStart = utcDayStart(now);
  const counted_today = state.sessions.filter((s) => counts(s) && s.started_at >= dayStart).length;
  const stuck = isStuck(state.sessions, cfg);
  const backoff = backoffUntil(state.sessions, cfg);
  const base = { counted_today, stuck, backoff_until: backoff && backoff > now ? backoff : null };
  const no = (status: ResidentStatus, detail: string, next_at: Date | null = null): Decision => ({ wake: false, status, detail, next_at, ...base });

  if (state.sessions[0]?.status === "running") return no("running", "a session is running");
  if (!state.enabled) return no("disabled", "agent is disabled");
  if (backoff && backoff > now) return no("backoff", `provider failures; retry after ${backoff.toISOString()}`, backoff);
  if (stuck) return no("stuck", `the last ${cfg.stuckAfter} sessions failed; wake it by hand once the cause is fixed`);
  const tomorrow = new Date(dayStart.getTime() + 86_400_000);
  if (counted_today >= cfg.maxWakesPerDay) return no("capped", `${counted_today} sessions today (max ${cfg.maxWakesPerDay})`, tomorrow);

  // The last session that saw the inbox: provider failures and interrupted sessions did not.
  const handled = state.sessions.find((s) => counts(s));
  const lastEnd = state.sessions.find((s) => s.finished_at)?.finished_at ?? null;
  const cooldownUntil = lastEnd ? new Date(lastEnd.getTime() + cfg.cooldownMs) : null;

  let reason: WakeReason | null = null;
  let detail = "";
  let next: Date | null = null;

  const fresh = state.unread.filter((t) => !handled || t > handled.started_at).sort((a, b) => a.getTime() - b.getTime());
  if (fresh.length) {
    const due = new Date(fresh[0].getTime() + cfg.debounceMs);
    if (due <= now) {
      reason = "inbox";
      detail = `${fresh.length} new inbox event${fresh.length > 1 ? "s" : ""}`;
    } else next = due;
  }
  if (!reason && cfg.dailyAtUtc) {
    const tick = dailyTickAt(now, cfg.dailyAtUtc);
    const lastStart = state.sessions.find((s) => counts(s))?.started_at ?? null;
    if (now >= tick && (!lastStart || lastStart < tick)) {
      reason = "daily";
      detail = "daily tick";
    } else {
      const nextTick = now >= tick ? new Date(tick.getTime() + 86_400_000) : tick;
      if (!next || nextTick < next) next = nextTick;
    }
  }
  if (!reason) return no("idle", fresh.length ? `debouncing ${fresh.length} event(s)` : "nothing to do", next);
  if (cooldownUntil && cooldownUntil > now) return no("idle", `cooldown after the last session (${reason} waits)`, cooldownUntil);
  return { wake: true, reason, status: "idle", detail, next_at: null, ...base };
}
