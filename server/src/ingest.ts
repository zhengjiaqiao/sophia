// 上报接口：每日上报、Sophia 自身错误事件。只收不读。用户反馈在 feedback.ts（单独的库）
import type { Env } from "./env";
import { badRequest, clientIp, json, readJson, utf8Bytes } from "./http";
import * as L from "./limits";
import { summarize } from "./retention";
import { asciiField, asObject, counts, installId, onlyKeys, parseDay } from "./validate";

const DAY_MS = 86_400_000;
const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * POST /v1/daily：每台电脑每天一行，后来的覆盖前面的（客户端当天会用累计数再报）。
 * 新建一行要过几道上限：这个 IP 今天新建的行数、没见过的电脑数（服务器版），全站当天新电脑数，字节预算；已有的行照样更新。
 * 预算满了先淘汰最旧的一天（已经不再收的日子，先并进按天汇总）再收；没有能淘汰的回 202 + stored:false。
 * 判断与写入是同一条语句，计数与记账由触发器在真写入时做（见迁移）
 */
export async function daily(req: Request, env: Env, now = Date.now()): Promise<Response> {
  const o = asObject(await readJson(req, L.DAILY_MAX_BYTES));
  onlyKeys(o, ["installId", "day", "version", "os", "arch", "counts"]);
  const id = installId(o.installId);
  const dayMs = parseDay(o.day);
  const today = Date.parse(`${utcDay(now)}T00:00:00Z`);
  if (dayMs < today - L.DAILY_MAX_AGE_DAYS * DAY_MS || dayMs > today + L.DAILY_FUTURE_TOLERANCE_DAYS * DAY_MS) {
    throw badRequest("day_out_of_range");
  }
  const version = asciiField(o.version, "version", L.VERSION_MAX_BYTES);
  const os = asciiField(o.os, "os", L.OS_MAX_BYTES);
  const arch = asciiField(o.arch, "arch", L.ARCH_MAX_BYTES);
  const c = counts(o.counts);

  const ip = clientIp(req);
  const newRowOk = (env.QUOTA?.left(ip, "daily") ?? 1) > 0;
  const newInstallOk = (env.QUOTA?.left(ip, "install") ?? 1) > 0;
  // ?1–?7 各列 ?8 全站当天新电脑上限 ?9 预算 ?10 这个 IP 还能新建行 ?11 这个 IP 还能来新电脑
  const args = [id, o.day, version, os, arch, JSON.stringify(c), new Date(now).toISOString(),
    L.NEW_INSTALLS_PER_DAY, (env.BUDGETS ?? L.WORKER_BUDGETS).daily, newRowOk ? 1 : 0, newInstallOk ? 1 : 0];
  const hadRow = "EXISTS (SELECT 1 FROM daily WHERE install_id = ?1 AND day = ?2)";
  const known = "EXISTS (SELECT 1 FROM installs WHERE install_id = ?1)";
  // date('now') 与触发器里的同源，按收到时的 UTC 日数新电脑
  const underNew = "COALESCE((SELECT n FROM daily_new WHERE day = date('now')), 0) < ?8";
  const fits = "(SELECT v FROM budget WHERE k = 'daily_bytes') < ?9";
  const upsert = () =>
    env.DB.prepare(
      `INSERT INTO daily (install_id, day, version, os, arch, counts_json, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
       WHERE ${hadRow} OR (?10 AND (${known} OR (?11 AND ${underNew})) AND ${fits})
       ON CONFLICT (install_id, day) DO UPDATE SET
         version = excluded.version, os = excluded.os, arch = excluded.arch,
         counts_json = excluded.counts_json, updated_at = excluded.updated_at
       RETURNING 1 AS ok`,
    ).bind(...args);

  const [state, done] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(`SELECT ${hadRow} AS had_row, ${known} AS known, ${underNew} AS under_new, ${fits} AS fits`).bind(...args.slice(0, 9)),
    upsert(),
  ]);
  const s = state.results[0] ?? {};
  let stored = done.results.length === 1;
  if (!stored && !s.had_row && newRowOk && (s.known || (newInstallOk && s.under_new)) && !s.fits) {
    stored = await evictOldestDay(env, now, args[8] as number, upsert);
  }
  if (!stored) return json({ stored: false }, 202);
  if (!s.had_row) env.QUOTA?.add(ip, "daily");
  if (!s.known) env.QUOTA?.add(ip, "install");
  return json({ ok: true });
}

/**
 * 每日上报的预算满了：最旧的一天要是已经不再收（早于 31 天），先并进按天汇总、再删这一天的原始行（触发器减账），
 * 然后重试写入。一次只淘汰一天；还在收的日子不动（汇总过的日子再来新行会丢），没有能淘汰的就不存
 */
async function evictOldestDay(env: Env, now: number, budget: number, upsert: () => D1PreparedStatement): Promise<boolean> {
  const oldest = (await env.DB.prepare("SELECT MIN(day) AS d FROM daily").first<{ d: string | null }>())?.d;
  const closed = utcDay(now - (L.DAILY_MAX_AGE_DAYS + 1) * DAY_MS); // 这一天及以前都不再收
  if (!oldest || oldest > closed) return false;
  // 账还是满的才删：两次查询之间别的请求可能已经淘汰过（汇总不动账，三条的判断一致）
  const full = "(SELECT v FROM budget WHERE k = 'daily_bytes') >= ?2";
  const res = await env.DB.batch([
    env.DB.prepare(summarize(`d.day = ?1 AND ${full}`)).bind(oldest, budget),
    env.DB.prepare(`DELETE FROM daily_kind WHERE day = ?1 AND ${full}`).bind(oldest, budget),
    env.DB.prepare(`DELETE FROM daily WHERE day = ?1 AND ${full}`).bind(oldest, budget),
    upsert(),
  ]);
  console.log("evict daily", oldest);
  return res[3].results.length === 1;
}

/** 一条事件入账的字节（各列 + 签名在两个索引里的两份 + 每条固定开销），与迁移里的触发器相同 */
const EVENT_ROW_BYTES =
  "(length(CAST(day AS BLOB)) + length(CAST(install_id AS BLOB)) + length(CAST(version AS BLOB)) + length(CAST(os AS BLOB)) + 3 * length(CAST(signature AS BLOB)) + length(CAST(body AS BLOB)) + length(CAST(at AS BLOB)) + (SELECT v FROM budget WHERE k = 'cost_event_row'))";

/**
 * POST /v1/event：同一台电脑同一签名每天一条，每天至多 EVENTS_PER_INSTALL_PER_DAY 条；这个 IP 今天存的条数有限额（服务器版）。
 * 全库事件有字节预算，满了按先来后到删最旧的事件、删到刚好够再存；删光也不够就不存。不收的回 202 + stored:false。
 * 查重（唯一索引）、名额与预算的判断、插入是同一条语句；扣名额、记字节由触发器在真插入时做（见迁移）。
 * 所以并发的重复请求只扣一次，没存下的不扣
 */
export async function event(req: Request, env: Env, now = Date.now()): Promise<Response> {
  const o = asObject(await readJson(req, L.EVENT_MAX_BYTES));
  onlyKeys(o, ["installId", "version", "os", "signature", "body"]);
  const id = installId(o.installId);
  const version = asciiField(o.version, "version", L.VERSION_MAX_BYTES);
  const os = asciiField(o.os, "os", L.OS_MAX_BYTES);
  const signature = asciiField(o.signature, "signature", L.SIGNATURE_MAX_BYTES);
  if (typeof o.body !== "string" || utf8Bytes(o.body) > L.EVENT_BODY_MAX_BYTES) throw badRequest("bad_body");

  const ip = clientIp(req);
  if ((env.QUOTA?.left(ip, "event") ?? 1) <= 0) return json({ stored: false }, 202);

  // ?1–?7 各列 ?8 每台每天上限 ?9 预算
  const args = [utcDay(now), id, version, os, signature, o.body, new Date(now).toISOString(),
    L.EVENTS_PER_INSTALL_PER_DAY, (env.BUDGETS ?? L.WORKER_BUDGETS).event];
  const dup = "EXISTS (SELECT 1 FROM event WHERE install_id = ?2 AND day = ?1 AND signature = ?5)";
  const quotaOk = "COALESCE((SELECT n FROM event_quota WHERE install_id = ?2 AND day = ?1), 0) < ?8";
  const used = "(SELECT v FROM budget WHERE k = 'event_bytes')";
  const insert = () =>
    env.DB.prepare(
      `INSERT OR IGNORE INTO event (day, install_id, version, os, signature, body, at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE ${quotaOk} AND ${used} < ?9
       RETURNING id`,
    ).bind(...args);

  const [state, inserted] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(`SELECT ${dup} AS dup, ${quotaOk} AS quota_ok, ${used} < ?9 AS fits`).bind(...args),
    insert(),
  ]);
  // 认 RETURNING 的行数而不是 meta.changes：后者把触发器里的改动也算进去
  let stored = inserted.results.length === 1;
  const s = state.results[0] ?? {};
  if (!stored && !s.dup && s.quota_ok && !s.fits) {
    // 至少腾出 need 字节账上才低于预算；全删了也不够就一条都不删。一次多腾出预算的 1/64（删光为止），
    // 免得满了以后每条新事件都要扫一遍全表。条件在语句里再判一遍：两次查询之间别的请求可能已经腾过了
    const need = `(${used} - ?9 + 1)`;
    const total = `(SELECT COALESCE(SUM(${EVENT_ROW_BYTES}), 0) FROM event)`;
    const target = `MIN(${need} + ?9 / 64, ${total})`;
    const [, retried] = await env.DB.batch<Record<string, unknown>>([
      env.DB.prepare(
        `DELETE FROM event WHERE ${need} > 0 AND NOT ${dup} AND ${quotaOk} AND ${total} >= ${need}
           AND id IN (
             SELECT id FROM (
               SELECT id, SUM(${EVENT_ROW_BYTES}) OVER (ORDER BY id ROWS UNBOUNDED PRECEDING) - ${EVENT_ROW_BYTES} AS before FROM event
             ) WHERE before < ${target})`,
      ).bind(...args),
      insert(),
    ]);
    stored = retried.results.length === 1;
  }
  if (stored) env.QUOTA?.add(ip, "event");
  return json({ stored }, 202);
}
