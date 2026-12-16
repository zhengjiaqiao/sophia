// node:http 把请求转成 Request 交给与 Worker 共用的 fetch 处理函数（ADR 0006）。
// 只听本机回环地址，外面经 nginx 进来；nginx 用 X-Real-IP 传客户端 IP，这里换成处理函数认的 CF-Connecting-IP（只当限流的键）
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import worker from "../index";
import { type App, ctx } from "./app";

/** 收到的请求转成 Request。客户端自己带的 CF-Connecting-IP 不认，只认 nginx 给的 X-Real-IP */
export function toRequest(req: IncomingMessage): Request {
  const headers = new Headers();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i].toLowerCase();
    if (name === "cf-connecting-ip" || name === "x-real-ip") continue;
    headers.append(name, req.rawHeaders[i + 1]);
  }
  const ip = req.headers["x-real-ip"];
  if (typeof ip === "string" && ip) headers.set("cf-connecting-ip", ip);
  const method = req.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(`http://localhost${req.url ?? "/"}`, {
    method,
    headers,
    body: hasBody ? (Readable.toWeb(req) as unknown as ReadableStream) : undefined,
    // @ts-expect-error Node 的 fetch 要求流式请求体声明 duplex
    duplex: hasBody ? "half" : undefined,
  });
}

async function send(res: Response, out: ServerResponse, head: boolean) {
  out.statusCode = res.status;
  res.headers.forEach((v, k) => out.setHeader(k, v));
  const body = head || !res.body ? undefined : Buffer.from(await res.arrayBuffer());
  out.end(body);
}

export function createApiServer(app: App): Server {
  const server = createServer(async (req, out) => {
    // 请求行里的反斜杠：URL 解析会把它当成斜杠，/v1\..\admin 就成了 /admin，绕过 nginx 只给 /admin 配的限流。一律 404
    if (req.url?.includes("\\")) {
      out.statusCode = 404;
      out.setHeader("content-type", "application/json");
      out.setHeader("cache-control", "no-store");
      out.end('{"error":"not_found"}');
      return;
    }
    try {
      // 请求体太大或读的途中出错，处理函数里会抛；这里兜底不带任何请求内容
      const res = await worker.fetch(toRequest(req) as Request<unknown, IncomingRequestCfProperties>, app.env, ctx());
      await send(res, out, req.method === "HEAD");
    } catch (e) {
      console.error("unhandled", e instanceof Error ? `${e.name}: ${e.message}` : String(e));
      if (!out.headersSent) {
        out.statusCode = 500;
        out.setHeader("content-type", "application/json");
        out.end('{"error":"internal"}');
      } else out.destroy();
    }
  });
  // 慢请求不占着连接：整个请求 30 秒内收完（截图 1.4 MB 足够）
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;

  return server;
}
