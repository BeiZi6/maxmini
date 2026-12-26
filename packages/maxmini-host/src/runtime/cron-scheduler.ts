/** B8: scheduled slots survive restart. Missed repeats coalesce into one wake, then resume after now. */
import type { CronJobRecord, CronRunRecord } from "../../../../protocol/types.js";
import type { MaxminiHostStore } from "../db/host-store.js";

const MINUTE = 60_000;

function field(text: string, min: number, max: number): Set<number> {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
    if (!match || (match[1] === "*" && match[2])) throw new Error("Invalid cron field");
    const lo = match[1] === "*" ? min : Number(match[1]);
    const hi = match[2] ? Number(match[2]) : match[1] === "*" || match[3] ? max : lo;
    const step = Number(match[3] ?? 1);
    if (lo < min || hi > max || lo > hi || !Number.isSafeInteger(step) || !step) throw new Error("Invalid cron range");
    for (let n = lo; n <= hi; n += step) values.add(n);
  }
  return values;
}

function parseSchedule(expression: string, timezone: string) {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error("Expected five cron fields");
  const minutes = field(parts[0]!, 0, 59);
  const hours = field(parts[1]!, 0, 23);
  const days = field(parts[2]!, 1, 31);
  const months = field(parts[3]!, 1, 12);
  const weekdays = field(parts[4]!, 0, 7);
  if (weekdays.has(7)) weekdays.add(0);
  const restrictedDays = !parts[2]!.startsWith("*") && !parts[4]!.startsWith("*");
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
  });
  // Walk real instants, not host-local dates: spring gaps disappear and both fall offsets are distinct slots.
  return (afterMs: number): number => {
    if (!Number.isFinite(afterMs)) throw new Error("Invalid schedule timestamp");
    let ts = (Math.floor(afterMs / MINUTE) + 1) * MINUTE;
    const end = ts + 8 * 366 * 24 * 60 * MINUTE; // Includes even the leap-year gap across 2100.
    while (ts < end) {
      const local = Object.fromEntries(clock.formatToParts(ts).map(p => [p.type, Number(p.value)]));
      const hour = local.hour!, minute = local.minute!;
      const dom = days.has(local.day!);
      const dow = weekdays.has(new Date(Date.UTC(local.year!, local.month! - 1, local.day!)).getUTCDay());
      const dateMatches = months.has(local.month!) && (restrictedDays ? dom || dow : dom && dow);
      if (dateMatches && hours.has(hour) && minutes.has(minute)) return ts;
      // Skip the middle of non-matching days, rechecking near midnight for offset changes.
      if (!dateMatches && hour < 21) ts += ((21 - hour) * 60 - minute) * MINUTE;
      else if (!dateMatches || !hours.has(hour)) ts += Math.min(30, 60 - minute) * MINUTE;
      else ts += MINUTE;
    }
    throw new Error("No matching cron date");
  };
}

export function computeNextCronTimestamp(cronExpr: string, afterMs: number, timezone = Intl.DateTimeFormat().resolvedOptions().timeZone): number | null {
  try { return parseSchedule(cronExpr, timezone)(afterMs); } catch { return null; }
}

function schedule(job: CronJobRecord) {
  if (job.cronExpression != null && job.runAtMs == null) return parseSchedule(job.cronExpression, job.timezone);
  if (job.cronExpression == null && job.runAtMs != null && Number.isFinite(new Date(job.runAtMs).getTime())) {
    new Intl.DateTimeFormat("en-US", { timeZone: job.timezone });
    return null;
  }
  throw new Error("Expected exactly one of cronExpression or runAtMs");
}

export function prepareCronJob(job: CronJobRecord, now: number): CronJobRecord {
  const next = schedule(job);
  const due = next ? next(now) : job.runAtMs!;
  return { ...job, nextRunAtMs: job.enabled ? due : null, updatedAtMs: now };
}

export interface CronTriggerPayload {
  job: CronJobRecord;
  run: CronRunRecord;
  origin: "cron" | "self_reminder";
}

interface CronOptions {
  hostStore: MaxminiHostStore;
  onTrigger: (payload: CronTriggerPayload) => Promise<void>;
  /** Check the exact persisted session and address. Never redirect an unconfirmed external destination. */
  canDeliver?: (job: Readonly<CronJobRecord>) => boolean;
  nowFn?: () => number;
  onError?: (error: unknown) => void;
}

type Claim = { job: CronJobRecord; run: CronRunRecord; error: string | null };

export class CronSchedulerService {
  private readonly hostStore: MaxminiHostStore;
  private readonly nowFn: () => number;
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private generation = 0;

  constructor(private readonly options: CronOptions) {
    this.hostStore = options.hostStore;
    this.nowFn = options.nowFn ?? Date.now;
  }

  start(intervalMs = 15_000): void {
    if (this.timer) return;
    const poll = () => void this.tick().catch(this.options.onError ?? console.error);
    this.timer = setInterval(poll, Math.max(500, intervalMs));
    this.timer.unref();
    poll();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.generation++;
  }

  upsertJob(job: CronJobRecord): CronJobRecord {
    const updated = prepareCronJob(job, this.nowFn());
    const due = job.runAtMs;
    if (due != null && job.enabled && this.hostStore.db.prepare("SELECT 1 FROM maxmini_cron_runs WHERE job_id=? AND scheduled_for_ms=?").get(job.jobId, due)) {
      throw new Error("Reminder already consumed");
    }
    this.hostStore.upsertCronJob(updated);
    return updated;
  }

  setEnabled(jobId: string, enabled: boolean): CronJobRecord {
    const job = this.hostStore.listCronJobs().find(j => j.jobId === jobId);
    if (!job) throw new Error("Cron job not found");
    if (job.enabled === enabled) return job;
    return this.upsertJob({ ...job, enabled });
  }

  /** Read current state, reserve the slot and advance it together; never hold SQLite across delivery. */
  private claim(jobId: string, now: number, manualId?: string): Claim | "duplicate" | null {
    const store = this.hostStore;
    store.db.exec("BEGIN IMMEDIATE");
    try {
      const job = store.listCronJobs().find(j => j.jobId === jobId);
      const result = job?.enabled ? this.reserve(job, now, manualId) : null;
      store.db.exec("COMMIT");
      return result;
    } catch (error) {
      store.db.exec("ROLLBACK");
      throw error;
    }
  }

  private reserve(job: CronJobRecord, now: number, manualId?: string): Claim | "duplicate" | null {
    let due = job.runAtMs ?? job.nextRunAtMs ?? now;
    let nextRunAtMs: number | null = null;
    let error: string | null = null;
    const manualRepeat = manualId !== undefined && job.cronExpression != null;
    try {
      const next = schedule(job);
      if (next) {
        // Legacy writers used createdAt + 60s even for daily jobs. Repair before checking whether it is due.
        const prior = job.lastRunAtMs ?? job.createdAtMs;
        if (job.nextRunAtMs == null || (job.lastRunAtMs == null && due === job.createdAtMs + MINUTE)) due = next(prior);
        if (manualRepeat) {
          nextRunAtMs = due;
          due = now;
        } else if (due <= now) nextRunAtMs = next(now);
      }
      if (manualId === undefined && due > now) {
        if (due !== job.nextRunAtMs) this.hostStore.upsertCronJob({ ...job, nextRunAtMs: due });
        return null;
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      due = now;
    }
    const runId = manualRepeat ? `${job.jobId}:manual:${encodeURIComponent(manualId!)}` : `${job.jobId}:${due}`;
    const run: CronRunRecord = {
      runId, jobId: job.jobId, scheduledForMs: due, startedAtMs: now, finishedAtMs: null, status: "running", error: null,
    };
    const inserted = this.hostStore.recordCronRun(run);
    // A legacy crash may have persisted the run without advancing the job. Do not strand that slot forever.
    if (inserted || !manualRepeat) {
      this.hostStore.upsertCronJob({
        ...job, enabled: !error && nextRunAtMs != null, lastRunAtMs: now, nextRunAtMs, updatedAtMs: now,
      });
    }
    return inserted ? { job, run, error } : "duplicate";
  }

  private async deliver({ job, run, error }: Claim): Promise<CronRunRecord> {
    try {
      if (error) throw new Error(error);
      const confirmed = this.options.canDeliver ? this.options.canDeliver({ ...job }) === true
        : ["local", "desktop", "sunny"].includes(job.originChannel);
      if (!job.originChannel.trim() || !job.sessionId.trim() || !confirmed) throw new Error("Unconfirmed original channel or session");
      await this.options.onTrigger({ job, run: { ...run }, origin: job.cronExpression ? "cron" : "self_reminder" });
    } catch (err) {
      error = (err instanceof Error ? err.message : String(err)) || "Cron delivery failed";
    }
    const finishedAtMs = Math.max(run.startedAtMs, this.nowFn());
    const status = error ? "failed" : "succeeded";
    this.hostStore.finishCronRun(run.runId, status, error, finishedAtMs);
    return { ...run, status, error, finishedAtMs };
  }

  /** Manual repeats keep their regular schedule; manually firing a reminder consumes its original slot. */
  async triggerManualRun(jobId: string, requestId?: string): Promise<CronRunRecord | null> {
    const now = this.nowFn();
    const claim = this.claim(jobId, now, requestId?.trim() || String(now));
    return claim && claim !== "duplicate" ? this.deliver(claim) : null;
  }

  async tick(overrideNowMs?: number): Promise<{ triggered: CronRunRecord[]; skipped: number }> {
    if (this.ticking) return { triggered: [], skipped: 0 };
    this.ticking = true;
    const generation = this.generation;
    const triggered: CronRunRecord[] = [];
    let skipped = 0;
    try {
      const now = overrideNowMs ?? this.nowFn();
      for (const job of this.hostStore.listCronJobs()) {
        if (generation !== this.generation) break;
        if (!job.enabled) continue;
        const claim = this.claim(job.jobId, now);
        if (claim === "duplicate") skipped++;
        else if (claim) triggered.push(await this.deliver(claim));
      }
    } finally {
      this.ticking = false;
    }
    return { triggered, skipped };
  }
}
