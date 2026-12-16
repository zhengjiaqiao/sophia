// 按 IP 每天的限额（#554）：服务器版在 env.QUOTA 上接进程内计数，Worker 没有这个绑定。
// 这里把一份小额度的限额接到 env 上，两边都跑：限的是「真存下的」，没存下的、重发的、更新的不算
import { describe, expect, it } from "vitest";
import { IpDailyQuota } from "../src/quota";
import { dailyBody, env, feedbackBody, freshIp, jpeg, postJson, postShot, utcDay, uuid } from "./helpers";

const LIMITS = { feedback: 2, shot: 3, install: 2, daily: 4, event: 3 };

/** 一份新限额接到 env 上；时钟可拨 */
function withQuota(limits = LIMITS, maxKeys = 1000) {
  const clock = { t: Date.now() };
  const quota = new IpDailyQuota(limits, maxKeys, () => clock.t);
  return { e: { ...env, QUOTA: quota } as Cloudflare.Env, clock, quota };
}

const secondsToUtcMidnight = (now: number) => Math.ceil((86_400_000 - (now % 86_400_000)) / 1000);

const shotId = async (res: Response) => (await res.json<{ id: string }>()).id;

describe("按 IP 每天的限额", () => {
  it("反馈：同一 IP 一天存满就 429 daily_quota（Retry-After 到 UTC 0 点）；换 IP 不受影响；已存过的重发照样 200", async () => {
    const { e } = withQuota();
    const ip = freshIp();
    const first = feedbackBody();
    expect((await postJson("/v1/feedback", first, ip, e)).status).toBe(200);
    expect((await postJson("/v1/feedback", feedbackBody(), ip, e)).status).toBe(200);
    const over = feedbackBody();
    const t0 = Date.now();
    const res = await postJson("/v1/feedback", over, ip, e);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "daily_quota" });
    const retry = Number(res.headers.get("retry-after"));
    expect(retry).toBeGreaterThan(0);
    expect(Math.abs(retry - secondsToUtcMidnight(t0))).toBeLessThanOrEqual(2);
    expect(await env.FB.prepare("SELECT COUNT(*) AS n FROM feedback WHERE id = ?1").bind(over.id).first()).toEqual({ n: 0 });
    // 响应丢了重试：已存下的照样 200
    expect((await postJson("/v1/feedback", first, ip, e)).status).toBe(200);
    expect((await postJson("/v1/feedback", feedbackBody(), freshIp(), e)).status).toBe(200);
  });

  it("反馈：没存下的不占额度（截图不合规 400、同 id 重发 200）；截图不合规先于限额", async () => {
    const { e } = withQuota();
    const ip = freshIp();
    const bad = feedbackBody({ shots: ["0123456789abcdef0123456789abcdef"] });
    expect((await postJson("/v1/feedback", bad, ip, e)).status).toBe(400);
    const a = feedbackBody();
    expect((await postJson("/v1/feedback", a, ip, e)).status).toBe(200);
    expect((await postJson("/v1/feedback", a, ip, e)).status).toBe(200);
    expect((await postJson("/v1/feedback", feedbackBody(), ip, e)).status).toBe(200);
    expect((await postJson("/v1/feedback", bad, ip, e)).status).toBe(400);
    expect((await postJson("/v1/feedback", feedbackBody(), ip, e)).status).toBe(429);
  });

  it("截图：同一 IP 一天至多 N 张，超了 429 daily_quota、不入库", async () => {
    const { e } = withQuota();
    const ip = freshIp();
    for (let i = 0; i < LIMITS.shot; i++) expect((await postShot(jpeg(64), ip, "text/plain", e)).status).toBe(200);
    const before = await env.FB.prepare("SELECT COUNT(*) AS n FROM shot").first();
    const res = await postShot(jpeg(64), ip, "text/plain", e);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "daily_quota" });
    expect(await env.FB.prepare("SELECT COUNT(*) AS n FROM shot").first()).toEqual(before);
    expect((await postShot(jpeg(64), freshIp(), "text/plain", e)).status).toBe(200);
  });

  it("截图：坏图不占额度", async () => {
    const { e } = withQuota();
    const ip = freshIp();
    for (let i = 0; i < 5; i++) expect((await postShot(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), ip, "text/plain", e)).status).toBe(400);
    expect(await shotId(await postShot(jpeg(64), ip, "text/plain", e))).toMatch(/^[0-9a-f]{32}$/);
  });

  it("每日上报：同一 IP 一天至多 N 台没见过的电脑；见过的电脑新的一天照样存", async () => {
    const { e } = withQuota({ ...LIMITS, daily: 100 });
    const ip = freshIp();
    const known = dailyBody({ day: utcDay(-1) });
    expect((await postJson("/v1/daily", known, ip, e)).status).toBe(200);
    expect((await postJson("/v1/daily", dailyBody(), ip, e)).status).toBe(200);
    const fresh = dailyBody();
    const res = await postJson("/v1/daily", fresh, ip, e);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ stored: false });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM installs WHERE install_id = ?1").bind(fresh.installId).first()).toEqual({ n: 0 });
    // 见过的电脑：新的一天、补报都存
    expect((await postJson("/v1/daily", { ...known, day: utcDay() }, ip, e)).status).toBe(200);
    // 别的 IP 不受影响
    expect((await postJson("/v1/daily", dailyBody(), freshIp(), e)).status).toBe(200);
  });

  it("每日上报：同一 IP 一天至多新建 N 行（一个安装 ID 能写 33 个日期）；已有的行照样更新", async () => {
    const { e } = withQuota({ ...LIMITS, install: 100 });
    const ip = freshIp();
    const a = dailyBody();
    for (let d = 0; d < LIMITS.daily; d++) expect((await postJson("/v1/daily", { ...a, day: utcDay(-d) }, ip, e)).status).toBe(200);
    const res = await postJson("/v1/daily", { ...a, day: utcDay(-LIMITS.daily) }, ip, e);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ stored: false });
    // 同一行再报（覆盖）不算新行
    const upd = await postJson("/v1/daily", { ...a, version: "2.0.0" }, ip, e);
    expect(upd.status).toBe(200);
    const rows = await env.DB.prepare("SELECT day, version FROM daily WHERE install_id = ?1 ORDER BY day DESC").bind(a.installId).all();
    expect(rows.results).toHaveLength(LIMITS.daily);
    expect(rows.results[0]).toEqual({ day: utcDay(), version: "2.0.0" });
  });

  it("事件：同一 IP 一天至多存 N 条，超了 202 stored:false；重复签名不占额度", async () => {
    const { e } = withQuota();
    const ip = freshIp();
    const ev = (signature: string) => ({ installId: uuid(), version: "1.4.0", os: "macos15", signature, body: "b" });
    const dup = ev("dup");
    expect(await (await postJson("/v1/event", dup, ip, e)).json()).toEqual({ stored: true });
    expect(await (await postJson("/v1/event", dup, ip, e)).json()).toEqual({ stored: false });
    expect(await (await postJson("/v1/event", ev("b"), ip, e)).json()).toEqual({ stored: true });
    expect(await (await postJson("/v1/event", ev("c"), ip, e)).json()).toEqual({ stored: true });
    const over = ev("d");
    const res = await postJson("/v1/event", over, ip, e);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ stored: false });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM event WHERE install_id = ?1").bind(over.installId).first()).toEqual({ n: 0 });
    expect(await (await postJson("/v1/event", ev("e"), freshIp(), e)).json()).toEqual({ stored: true });
  });

  it("UTC 日一换额度重新计", async () => {
    const { e, clock } = withQuota();
    const ip = freshIp();
    for (let i = 0; i < LIMITS.feedback; i++) expect((await postJson("/v1/feedback", feedbackBody(), ip, e)).status).toBe(200);
    expect((await postJson("/v1/feedback", feedbackBody(), ip, e)).status).toBe(429);
    clock.t += 86_400_000;
    expect((await postJson("/v1/feedback", feedbackBody(), ip, e)).status).toBe(200);
  });
});

describe("限额的计数表", () => {
  it("只记今天、按类别分开；IP 记满了之后新来的 IP 合用一份额度（内存有上限）", () => {
    let t = Date.parse("2026-10-18T23:59:59Z");
    const q = new IpDailyQuota(LIMITS, 2, () => t);
    q.add("a", "feedback");
    expect(q.left("a", "feedback")).toBe(1);
    expect(q.left("a", "shot")).toBe(3);
    q.add("b", "shot", 3);
    expect(q.left("b", "shot")).toBe(0);
    // 第三个、第四个 IP：合用溢出的那一份
    q.add("c", "feedback", 2);
    expect(q.left("d", "feedback")).toBe(0);
    expect(q.left("a", "feedback")).toBe(1);
    t += 1000; // 过了 UTC 0 点
    expect(q.left("a", "feedback")).toBe(2);
    expect(q.left("d", "feedback")).toBe(2);
  });
});
