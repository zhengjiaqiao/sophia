// 服务器版独有的部分（ADR 0006）：真 HTTP 进出、IP 只认 nginx 给的、限流真的生效、每天的时间点、备份、迁移只跑一次。
// 只在 Node 那一遍跑（vitest.node.config.ts）
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { IP_DAILY_QUOTA, RATE_LIMIT_PER_MINUTE, SERVER_BUDGETS } from "../../src/limits";
import { RateLimiter, backup, nextRun, open } from "../../src/node/app";
import { Database, migrate } from "../../src/node/d1";
import { createApiServer } from "../../src/node/server";
import { dailyBody, feedbackBody, jpeg, b64 } from "../helpers";

const root = path.resolve(import.meta.dirname, "../..");
const tempDir = () => mkdtempSync(path.join(realpathSync(tmpdir()), "sophia-api-node-"));

const app = open({ dataDir: tempDir(), root, adminToken: "node-admin-token" });
const server = createApiServer(app);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
afterAll(() => new Promise<void>((r) => server.close(() => (app.close(), r()))));

let seq = 0;
const ip = () => `192.0.2.${++seq}`;

describe("HTTP 进出", () => {
  it("每日上报经真 HTTP 收下；HEAD 统计页不带正文", async () => {
    const res = await fetch(`${base}/v1/daily`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": ip() },
      body: JSON.stringify(dailyBody()),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    const head = await fetch(`${base}/admin`, { method: "HEAD", headers: { authorization: "Bearer node-admin-token" } });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("截图：1 MiB 的图经真 HTTP 传上去，统计页原样取回", async () => {
    const img = jpeg(1024 * 1024);
    const up = await fetch(`${base}/v1/shot`, { method: "POST", headers: { "content-type": "text/plain", "x-real-ip": ip() }, body: b64(img) });
    expect(up.status).toBe(200);
    const { id } = (await up.json()) as { id: string };
    const got = await fetch(`${base}/admin/shot/${id}`, { headers: { authorization: "Bearer node-admin-token" } });
    expect(got.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(img);
  });

  it("限流按 nginx 给的 X-Real-IP 计；客户端自己带的 CF-Connecting-IP 不认", async () => {
    const who = ip();
    const post = (headers: Record<string, string>) =>
      fetch(`${base}/v1/daily`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(dailyBody()) });
    for (let i = 0; i < RATE_LIMIT_PER_MINUTE; i++) {
      // 每次换一个伪造的 CF-Connecting-IP：不认它，所以都算在同一个 X-Real-IP 上
      expect((await post({ "x-real-ip": who, "cf-connecting-ip": `198.51.100.${i}` })).status).toBe(200);
    }
    const limited = await post({ "x-real-ip": who, "cf-connecting-ip": "198.51.100.250" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect((await post({ "x-real-ip": ip() })).status).toBe(200);
  });
});

describe("路径里的反斜杠", () => {
  /** 原样发出请求行（fetch 会把反斜杠规范成斜杠，这里要的就是没规范过的） */
  const rawGet = (target: string, headers = "") =>
    new Promise<string>((resolve, reject) => {
      const { port } = server.address() as AddressInfo;
      const sock = connect(port, "127.0.0.1", () => sock.write(`GET ${target} HTTP/1.1\r\nHost: x\r\n${headers}Connection: close\r\n\r\n`));
      let out = "";
      sock.on("data", (d) => (out += d));
      sock.on("end", () => resolve(out));
      sock.on("error", reject);
    });

  it("请求行里带反斜杠一律 404：/v1\\..\\admin 不会被规范成 /admin（绕过 nginx 给 /admin 的限流）", async () => {
    const auth = "Authorization: Bearer node-admin-token\r\n";
    expect(await rawGet("/admin", auth)).toMatch(/^HTTP\/1\.1 200/);
    for (const t of ["/v1\\..\\admin", "/v1/..\\admin", "/admin\\", "/v1/daily\\"]) {
      const res = await rawGet(t, auth);
      expect(res, t).toMatch(/^HTTP\/1\.1 404/);
      expect(res).toContain('{"error":"not_found"}');
    }
  });
});

describe("服务器版的运行环境", () => {
  it("字节预算用服务器版的那一套；按 IP 每天的限额接上了", () => {
    expect(app.env.BUDGETS).toEqual(SERVER_BUDGETS);
    expect(app.env.QUOTA).toBeDefined();
  });

  it("按 IP 每天的限额经真 HTTP 生效：同一 X-Real-IP 一天的反馈存满就 429 daily_quota", async () => {
    const who = ip();
    const post = () =>
      fetch(`${base}/v1/feedback`, { method: "POST", headers: { "content-type": "application/json", "x-real-ip": who }, body: JSON.stringify(feedbackBody()) });
    for (let i = 0; i < IP_DAILY_QUOTA.feedback; i++) expect((await post()).status).toBe(200);
    const over = await post();
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ error: "daily_quota" });
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("两个库都开着 secure_delete（删掉的内容清零）、WAL 文件收尾后截到 64 MiB 以内", () => {
    for (const db of [app.db, app.fb]) {
      expect(db.raw.prepare("PRAGMA secure_delete").get()).toEqual({ secure_delete: 1 });
      expect(db.raw.prepare("PRAGMA journal_size_limit").get()).toEqual({ journal_size_limit: 64 * 1024 * 1024 });
    }
  });
});

describe("限流", () => {
  it("每个键一个窗口至多 N 次，下一个窗口重新计", async () => {
    let t = 0;
    const rl = new RateLimiter(2, 60_000, () => t);
    expect((await rl.limit({ key: "a" })).success).toBe(true);
    expect((await rl.limit({ key: "a" })).success).toBe(true);
    expect((await rl.limit({ key: "a" })).success).toBe(false);
    expect((await rl.limit({ key: "b" })).success).toBe(true);
    t = 60_000;
    expect((await rl.limit({ key: "a" })).success).toBe(true);
  });
});

describe("定时任务的时间点", () => {
  it("与 Worker 的 cron 一样是每天 UTC 03:17", () => {
    expect(new Date(nextRun(Date.parse("2026-10-16T01:00:00Z"))).toISOString()).toBe("2026-10-16T03:17:00.000Z");
    expect(new Date(nextRun(Date.parse("2026-10-16T03:17:00Z"))).toISOString()).toBe("2026-10-17T03:17:00.000Z");
    expect(new Date(nextRun(Date.parse("2026-12-31T23:59:00Z"))).toISOString()).toBe("2027-01-01T03:17:00.000Z");
  });
});

describe("备份", () => {
  it("两个库各存一份能打开的快照，只留最近 7 天，同一天重跑覆盖", async () => {
    const dir = tempDir();
    const a = open({ dataDir: dir, root, rateLimit: false });
    await a.env.DB.prepare("INSERT INTO installs (install_id, first_seen) VALUES ('x', '2026-10-16')").run();
    const backups = path.join(dir, "backup");
    const day = (d: string) => Date.parse(`${d}T03:17:00Z`);
    for (const d of ["2026-10-01", "2026-10-09", "2026-10-10", "2026-10-16"]) backup(a, dir, day(d));
    backup(a, dir, day("2026-10-16"));
    a.close();

    expect(readdirSync(backups).sort()).toEqual([
      "feedback-2026-10-10.db",
      "feedback-2026-10-16.db",
      "telemetry-2026-10-10.db",
      "telemetry-2026-10-16.db",
    ].sort());
    const copy = new Database(path.join(backups, "telemetry-2026-10-16.db"));
    expect(copy.raw.prepare("SELECT install_id FROM installs").all().map((r) => r.install_id)).toEqual(["x"]);
    copy.close();
  });
});

describe("迁移", () => {
  it("只跑没跑过的，按文件名顺序；记在 d1_migrations", () => {
    const dir = tempDir();
    const migrations = path.join(dir, "m");
    const db = new Database(path.join(dir, "x.db"));
    expect(existsSync(migrations)).toBe(false);
    mkdirSync(migrations);
    writeFileSync(path.join(migrations, "0001_a.sql"), "CREATE TABLE a (x);");
    expect(migrate(db, migrations)).toEqual(["0001_a.sql"]);
    writeFileSync(path.join(migrations, "0002_b.sql"), "INSERT INTO a VALUES (1);");
    expect(migrate(db, migrations)).toEqual(["0002_b.sql"]);
    expect(migrate(db, migrations)).toEqual([]);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM a").get()).toEqual(expect.objectContaining({ n: 1 }));
    db.close();
  });

  it("一个迁移出错整个回滚，不记已应用", () => {
    const dir = tempDir();
    const db = new Database(path.join(dir, "x.db"));
    mkdirSync(path.join(dir, "m"));
    writeFileSync(path.join(dir, "m", "0001_bad.sql"), "CREATE TABLE a (x); INSERT INTO nope VALUES (1);");
    expect(() => migrate(db, path.join(dir, "m"))).toThrow();
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'a'").get()).toEqual(expect.objectContaining({ n: 0 }));
    db.close();
  });
});
