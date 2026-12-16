// 服务器版的运行环境：两个 SQLite 库、进程内限流与按 IP 每天的限额、服务器版的字节预算、每天的定时任务与备份（ADR 0006）。
// 处理请求与定时任务的逻辑都是 src/ 下与 Worker 共用的那一份
import { timingSafeEqual } from "node:crypto";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import type { Env } from "../env";
import worker from "../index";
import { RATE_LIMIT_PER_MINUTE, RATE_LIMIT_PERIOD_SECONDS, SERVER_BUDGETS } from "../limits";
import { IpDailyQuota } from "../quota";
import { Database, asD1, migrate } from "./d1";

// 统计页比对口令用的是 Workers 才有的 crypto.subtle.timingSafeEqual（admin.ts），Node 上补上同语义的一个
const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual?: (a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView) => boolean };
if (!subtle.timingSafeEqual) {
  const view = (x: ArrayBuffer | ArrayBufferView) => (ArrayBuffer.isView(x) ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength) : new Uint8Array(x));
  subtle.timingSafeEqual = (a, b) => {
    const [x, y] = [view(a), view(b)];
    if (x.byteLength !== y.byteLength) throw new TypeError("Input buffers must have the same byte length");
    return timingSafeEqual(x, y);
  };
}

/** 与 Worker 的限流绑定同一个接口：按键在固定窗口里计数。键（IP）只在内存里、一个窗口后就清掉 */
export class RateLimiter {
  private counts = new Map<string, number>();
  private windowStart = 0;

  constructor(
    private readonly limitPerPeriod = RATE_LIMIT_PER_MINUTE,
    private readonly periodMs = RATE_LIMIT_PERIOD_SECONDS * 1000,
    private readonly now = () => Date.now(),
  ) {}

  async limit({ key }: { key: string }): Promise<{ success: boolean }> {
    const t = this.now();
    if (t - this.windowStart >= this.periodMs) {
      this.counts.clear();
      this.windowStart = t;
    }
    const n = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, n);
    return { success: n <= this.limitPerPeriod };
  }
}

export interface Options {
  /** 数据目录：telemetry.db、feedback.db、backup/ */
  dataDir: string;
  /** server/ 目录（找 migrations、migrations-feedback） */
  root: string;
  adminToken?: string;
  rateLimit?: boolean;
}

export interface App {
  env: Env;
  db: Database;
  fb: Database;
  close(): void;
}

export function open({ dataDir, root, adminToken, rateLimit = true }: Options): App {
  mkdirSync(dataDir, { recursive: true });
  const db = new Database(path.join(dataDir, "telemetry.db"));
  const fb = new Database(path.join(dataDir, "feedback.db"));
  migrate(db, path.join(root, "migrations"));
  migrate(fb, path.join(root, "migrations-feedback"));
  const env: Env = {
    DB: asD1(db),
    FB: asD1(fb),
    RL: rateLimit ? (new RateLimiter() as unknown as RateLimit) : undefined,
    ADMIN_TOKEN: adminToken || undefined,
    QUOTA: new IpDailyQuota(),
    BUDGETS: SERVER_BUDGETS,
  };
  return {
    env,
    db,
    fb,
    close() {
      db.close();
      fb.close();
    },
  };
}

/** Worker 的 cron 是「每天 UTC 03:17」，这里算下一次 */
export function nextRun(now: number, hour = 3, minute = 17): number {
  const d = new Date(now);
  const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour, minute);
  return t > now ? t : t + 86_400_000;
}

/** 每个库各存一份当天的快照，删掉超过 keep 天的。文件名 <库>-<UTC 日期>.db，同一天重跑先删旧的 */
export function backup(app: App, dataDir: string, now: number, keep = 7) {
  const dir = path.join(dataDir, "backup");
  mkdirSync(dir, { recursive: true });
  const day = new Date(now).toISOString().slice(0, 10);
  for (const [name, db] of [["telemetry", app.db], ["feedback", app.fb]] as const) {
    const file = path.join(dir, `${name}-${day}.db`);
    rmSync(file, { force: true });
    db.backupTo(file);
  }
  const cutoff = new Date(now - keep * 86_400_000).toISOString().slice(0, 10);
  for (const f of readdirSync(dir)) {
    const m = /^(telemetry|feedback)-(\d{4}-\d{2}-\d{2})\.db$/.exec(f);
    if (m && m[2] <= cutoff) rmSync(path.join(dir, f), { force: true });
  }
}

/** 每天 UTC 03:17：保留期清理（与 Worker 同一个 scheduled），再备份。出错只记一行，不停服务 */
export function schedule(app: App, dataDir: string): () => void {
  let timer: NodeJS.Timeout;
  const arm = () => {
    timer = setTimeout(async () => {
      const at = Date.now();
      try {
        await worker.scheduled!({ scheduledTime: at, cron: "17 3 * * *", noRetry() {} } as ScheduledController, app.env, ctx());
      } catch (e) {
        console.error("retention failed", e instanceof Error ? `${e.name}: ${e.message}` : String(e));
      }
      try {
        backup(app, dataDir, at);
      } catch (e) {
        console.error("backup failed", e instanceof Error ? `${e.name}: ${e.message}` : String(e));
      }
      arm();
    }, nextRun(Date.now()) - Date.now());
  };
  arm();
  return () => clearTimeout(timer);
}

/** 处理函数不用 ctx，给个空壳 */
export const ctx = () => ({ waitUntil() {}, passThroughOnException() {}, props: {} }) as unknown as ExecutionContext;
