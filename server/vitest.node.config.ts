import path from "node:path";
import { defineConfig } from "vitest/config";

// 同一批测试在服务器版上再跑一遍（ADR 0006）：Node + node:sqlite 真文件，
// `cloudflare:test` / `cloudflare:workers` 换成 test/node/ 下的替身
export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:test": path.join(import.meta.dirname, "test/node/cloudflare-test.ts"),
      "cloudflare:workers": path.join(import.meta.dirname, "test/node/cloudflare-workers.ts"),
    },
  },
  test: { environment: "node", setupFiles: ["./test/apply-migrations.ts"], include: ["test/**/*.test.ts"] },
});
