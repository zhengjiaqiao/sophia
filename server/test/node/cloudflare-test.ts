// Node 那一遍测试里替代 `cloudflare:test`：只实现测试用到的几个
import { ctx } from "../../src/node/app";

export type D1Migration = { name: string; queries: string[] };

export const createExecutionContext = ctx;
export async function waitOnExecutionContext(_ctx: ExecutionContext) {}
export const createScheduledController = (o: { scheduledTime: number; cron: string }) =>
  ({ ...o, noRetry() {} }) as ScheduledController;
/** 迁移已在建 env 时应用过 */
export async function applyD1Migrations(_db: D1Database, _migrations: D1Migration[]) {}
