import type { StoreBudgets } from "./limits";
import type { IpDailyQuota } from "./quota";

export interface Env {
  DB: D1Database;
  /** 用户反馈与截图的库（sophia-feedback），和 DB 分开 */
  FB: D1Database;
  /** 按 IP 的限流绑定；免费档不可用时从 wrangler.jsonc 删掉，这里就是 undefined，跳过限流 */
  RL?: RateLimit;
  /** 统计页口令（wrangler secret）；没设时统计页一律 401 */
  ADMIN_TOKEN?: string;
  /** 按 IP 每天的限额：只有服务器版接上（src/node/app.ts），Worker 上是 undefined，跳过 */
  QUOTA?: IpDailyQuota;
  /** 字节预算：服务器版传 SERVER_BUDGETS，Worker 上是 undefined，用 WORKER_BUDGETS */
  BUDGETS?: StoreBudgets;
}
