// Node 那一遍测试（vitest.node.config.ts）里替代 `cloudflare:workers`：env 是服务器版的运行环境，
// 两个库建在临时目录的真 SQLite 文件上（每个测试文件一份），迁移由 open() 应用
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { open } from "../../src/node/app";

const app = open({
  dataDir: mkdtempSync(path.join(realpathSync(tmpdir()), "sophia-api-test-")),
  root: path.resolve(import.meta.dirname, "../.."),
  adminToken: "test-admin-token",
});

export const env = { ...app.env, TEST_MIGRATIONS: [], TEST_FB_MIGRATIONS: [], TEST_RUNTIME: "node" } as unknown as Cloudflare.Env;
