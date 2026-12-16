// 按 IP 每天的限额（#554）：进程内按「IP × 类别」计数，UTC 日一换整张表清掉。只在服务器版接上（env.QUOTA）。
// IP 只在内存里当键，不写库、不写日志；处理函数只数真存下的（见 limits.ts 的 IP_DAILY_QUOTA）
import { IP_DAILY_QUOTA, IP_QUOTA_MAX_KEYS, type QuotaKind } from "./limits";

/** 记满了之后新来的 IP 合用的那一份 */
const OVERFLOW = "*";

export class IpDailyQuota {
  private day = "";
  private used = new Map<string, Partial<Record<QuotaKind, number>>>();

  constructor(
    private readonly limits: Record<QuotaKind, number> = IP_DAILY_QUOTA,
    private readonly maxKeys = IP_QUOTA_MAX_KEYS,
    private readonly now = () => Date.now(),
  ) {}

  private entry(ip: string) {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (day !== this.day) {
      this.used.clear();
      this.day = day;
    }
    let e = this.used.get(ip);
    if (!e) {
      const key = this.used.size >= this.maxKeys ? OVERFLOW : ip;
      e = this.used.get(key) ?? {};
      this.used.set(key, e);
    }
    return e;
  }

  /** 这个 IP 今天这一类还能存几个 */
  left(ip: string, kind: QuotaKind): number {
    return Math.max(0, this.limits[kind] - (this.entry(ip)[kind] ?? 0));
  }

  /** 这个 IP 今天这一类又存下了 n 个 */
  add(ip: string, kind: QuotaKind, n = 1) {
    const e = this.entry(ip);
    e[kind] = (e[kind] ?? 0) + n;
  }
}
