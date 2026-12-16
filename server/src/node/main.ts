// 服务器版入口（ADR 0006）。配置全走环境变量（systemd 的 EnvironmentFile）：
//   SOPHIA_API_PORT（默认 8787）、SOPHIA_API_DATA（数据目录）、SOPHIA_API_ROOT（迁移所在目录，默认本文件旁边）、ADMIN_TOKEN
import path from "node:path";
import { fileURLToPath } from "node:url";
import { open, schedule } from "./app";
import { createApiServer } from "./server";

function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dataDir = process.env.SOPHIA_API_DATA ?? path.join(here, "data");
  const app = open({ dataDir, root: process.env.SOPHIA_API_ROOT ?? here, adminToken: process.env.ADMIN_TOKEN });
  const stopSchedule = schedule(app, dataDir);

  const server = createApiServer(app);

  const port = Number(process.env.SOPHIA_API_PORT ?? 8787);
  server.listen(port, "127.0.0.1", () => console.log(`sophia-api listening on 127.0.0.1:${port}`));

  const stop = () => {
    stopSchedule();
    server.close(() => {
      app.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main();
