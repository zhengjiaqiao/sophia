# Sophia 接收服务（`api.sophiakit.com`；旧版本仍发 Worker `api`）

Sophia 公开版的自动上报和应用内反馈发到这里。需求见 `docs/specs/2026-10-04-reporting-feedback.md`（R1–R4、R12、R14），搬迁决定见 `docs/adr/0006-report-receiver-on-server.md`。

**同一份代码，两处运行**（`src/` 只用 Web 标准的 `Request` / `Response` 与 D1 的一小块接口）：

| | 服务器（正式，2026-10-16 起的版本） | Cloudflare Worker（2026-10-16 之前的版本） |
|---|---|---|
| 地址 | `https://api.sophiakit.com`（测试 `https://api-test.sophiakit.com`） | `https://api.sophiakit.workers.dev`（测试 `api-test.…`） |
| 运行 | 阿里云轻量服务器（上海）上的 Node 24，`src/node/` 外壳：`node:http` 转请求、`node:sqlite` 实现 D1 接口、进程内限流与定时任务；systemd `sophia-api@prod` / `@test`，nginx 反代 | Worker + 两个 D1 库，停在免费档、不绑付款卡 |
| 存储 | 两个 SQLite 文件 `/var/lib/sophia-api/<实例>/telemetry.db`、`feedback.db`（WAL，`auto_vacuum = FULL` 与 D1 一致） | D1 `sophia-telemetry`、`sophia-feedback` |
| 状态 | 主力 | 保留到旧版本基本没人用；数据不互通，D1 旧数据要不要导入以后再定（#282） |

下文「收什么」「统计页」「第三段：反馈」两边一样；部署分两节：「部署：服务器」与「部署：Worker（旧版本）」。

## 收什么

| 接口 | 内容 | 上限 |
|---|---|---|
| `POST /v1/daily` | 每日上报（JSON）：安装 ID（小写 UUID v4）、日期、版本、系统、架构、两层异常次数 | 整条 ≤ 4 KB；版本、系统 ≤ 32 字节，架构 ≤ 16 字节，只收可打印 ASCII；日期在 31 天内（客户端本地日期可比 UTC 早一天）；同一台电脑同一天只有一行，后来的覆盖前面的；见下文「写不满库」的几道上限，不收的回 202 + `{"stored": false}` |
| `POST /v1/event` | Sophia 自身错误 / 崩溃（JSON）：安装 ID、版本、系统、签名、去隐私后的原文 | 整条 ≤ 64 KB、原文 ≤ 32 KB；签名 ≤ 128 字节、版本与系统 ≤ 32 字节，只收可打印 ASCII；同一台电脑同一签名每天一条、每天至多 20 条；同一 IP 每天至多存 100 条（服务器版）；全库事件有字节预算，满了删最旧的。不收的回 202 + `{"stored": false}` |
| `POST /v1/shot` | 反馈截图：请求体是一张 JPEG 的标准 base64 文本（`content-type: text/plain`，带补齐、不换行，解出来开头是 `FF D8 FF`），回 `{"id": "<32 位小写 hex>"}` | 解码后 ≤ 1 MiB，请求体 ≤ 1398104 字节（边读边数，不信 `Content-Length`）；同一 IP 每天至多 40 张（服务器版）；全站每天至多 280 张新截图；截图有总字节预算（见「第三段：反馈」） |
| `POST /v1/feedback` | 用户反馈（JSON）：`id`（32 位小写 hex，客户端每份草稿生成一次、重试复用）、`text`、`shots`（截图 id 数组）、`installId`（可不带或 `null`）、`diagnostics`、`version`、`os`、`arch`，回 `{"ok": true}` | 整条 ≤ 64 KiB；文字去掉首尾空白后 1–8000 字符；截图至多 3 张、不重复，必须是 24 小时内传上来、还没挂到别的反馈上的；诊断 ≤ 32 KiB；版本、系统 ≤ 32 字节，架构 ≤ 16 字节，只收可打印 ASCII；同一 IP 每天至多 10 条（服务器版）；全站每天至多 200 条；文字有总字节预算 |
| `GET /admin` | 统计页（只有维护者能看） | 管理口令 |
| `GET /admin/shot/<id>` | 反馈截图原图（`image/jpeg`，`cache-control: private, no-store`） | 同一管理口令；没有的 404 |

两层异常的类别（`counts`）：`self` 里是 `panic`、`pageFault`、`uncaught`、`internal`；`external` 里是 `network`、`upstream`、`writeFailure`、`auth`。不认识的类别、字段一律 400——加类别时先改 `src/limits.ts` 并部署服务端，再发客户端。

所有上限集中在 `src/limits.ts`。出错一律回 JSON `{"error": "<代号>"}`，不带调用栈：400 形状不对、413 太大、404 / 405 路径或方法不对、429 被限流（`rate_limited`）或这个 IP 当天的反馈 / 截图额度用完（`daily_quota`，服务器版），都带 `Retry-After`、503 反馈库当天收满（`busy`）或存满（`full`）。反馈两个接口的代号见「第三段：反馈」。

**造出来的安装 ID 写不满库。** 安装 ID 可以随便造，按电脑的上限挡不住刷库，所以另有几道上限（数字都在 `src/limits.ts`）：

- **按 IP 每天的限额**（只在服务器版，#554）：同一 IP 每天（收到时的 UTC 日）至多存反馈 10 条、截图 40 张、没见过的电脑 50 台、新建的每日上报行 500 行、事件 100 条，只数真存下的（同一行再报的覆盖、重发、被拒的都不算）。进程内计数（`src/quota.ts`），IP 只在内存里当键、UTC 日一换整张表清掉，记满 10 万个 IP 后新来的合用一份额度。国内运营商常让很多用户共用出口 IP，额度按「一个出口后面几十台」留了余量。反馈与截图超了回 429 `daily_quota`（`Retry-After` 到 UTC 0 点），每日上报与事件超了回 202 + `{"stored": false}`。Worker 的实例随时换、各机房各算各的，进程内计数没有意义，那边没有这道。
- **当天新电脑数**：全站每天至多 2 万台没见过的电脑。见过的电脑（`installs` 表里有）新的一天、补报都不受这条限。
- **字节预算**：`budget` 表记着每日上报（含 `installs`）和事件各占了多少字节，每行按「各列实际字节 + 固定开销」记。**满了按时间淘汰最旧的再收**：每日上报一次淘汰最旧的一天，而且只淘汰已经不再收的日子（早于 31 天），先并进 `daily_summary`（台数、版本与系统分布、各类次数之和）再删原始行；全是还在收的日子就不收新行（已有的行照样更新）。事件按先来后到删最旧的、删到刚好够；删光也不够就不存。两处各一套预算：Worker 每日上报 240 MB、事件 80 MB，加上其他表预留 30 MB 合计 350 MB（D1 免费档单库 500 MB）；服务器版每日上报 448 MiB、事件 128 MiB、预留 64 MiB（盘的核算见「部署：服务器」）。
- **固定开销**是用最大尺寸的行实测后取的上界，存在 `budget` 的 `cost_*` 配置行里：每日上报每行 256、每台新电脑 160、每条事件 3072 字节（事件看原文长短，一页刚好只放得下一条时最费，实测要 2351）。`test/capacity.test.ts` 用最大尺寸的行灌库（D1 与服务器的 SQLite 各一遍），断言库文件实际长的不超过账上记的。
- **够多少真实用户**：真实的每日上报一行约 450 字节入账，Worker 的 240 MB 约 55 万行、服务器版的 448 MiB 约 100 万行，保留 13 个月大约够日活 1400 / 2600 台常年跑满；再多就开始淘汰最旧的日子（按天汇总的数字还在）。事件按每条带 3 KB 原文算约 6.6 KB 入账，80 MB 约 1.2 万条、128 MiB 约 2 万条。

统计页的两层 / 各类异常合计读 `daily_kind`：每日上报写入、覆盖时由触发器按天累加，不在打开统计页时逐行拆 `counts_json`（42 万行时要好几秒，服务器版会卡住整个进程，#554）。

计数和记账都由迁移里的触发器在真写入、删除时做，判断和写入是同一条 SQL。事件的查重（唯一索引）、名额、预算也在同一条语句里，并发的重复请求只扣一次，没存下的不扣。定时任务清理后按实际剩下的行重算账。

**保留期**（每天 UTC 03:17 的定时任务，`src/retention.ts`）：每日上报原始记录 13 个月，之后按天并进 `daily_summary`（台数、版本分布、系统分布、各类次数之和）再删；错误事件 13 个月；每台每天的事件计数、每天新电脑数 7 天；`installs` 里没有剩下每日记录的电脑删掉；字节预算按剩下的重算。反馈库：没挂到反馈上的截图 24 小时后删；反馈与它的截图 12 个月；每天的计数 7 天；字节预算按剩下的重算。

## 统计页

打开 `https://api.sophiakit.com/admin`（旧版本的数据在 `https://api.sophiakit.workers.dev/admin`），浏览器弹出登录框：用户名随便填，密码填管理口令（也认 `Authorization: Bearer <口令>`）。页面内容：近 30 天日活与两层异常次数、月活、最近一天的版本与系统分布、近 30 天各类异常、错误事件按签名合并（条数、电脑数、最近一次、样本原文）、最新 100 条反馈（时间、版本 / 系统 / 架构、安装 ID 前 8 位、文字、截图缩略图（长边至多 160，点开看原图）、诊断内容折叠）。页面只从本站加载截图（CSP `img-src 'self'`），不加载任何外部资源，所有内容先转义。

没有做的：留存、升级进度的趋势（spec R4 里有），等数据攒起来再定怎么看。

## 本地开发

需要 Node 22 以上。

```sh
cd server
npm ci
cp .dev.vars.example .dev.vars          # 本机的管理口令，已在 .gitignore
npx wrangler d1 migrations apply sophia-telemetry --local   # 建本地表；打印 ✅ 后若不退出，Ctrl-C 即可
npx wrangler d1 migrations apply sophia-feedback --local    # 反馈库，同上
npx wrangler dev                        # http://localhost:8787
```

本地状态（D1、限流计数）在 `.wrangler/`，已在 `.gitignore`。冒烟：

```sh
curl -s -H 'content-type: application/json' -d '{"installId":"'$(uuidgen | tr A-Z a-z)'","day":"'$(date -u +%F)'","version":"0.0.0","os":"macOS 15","arch":"aarch64","counts":{"self":{},"external":{}}}' http://localhost:8787/v1/daily
curl -s -u x:change-me-local-only http://localhost:8787/admin | head
```

客户端拼地址的方式是「基址 + `/v1/daily`」，所以基址写 `http://localhost:8787`（不带结尾斜杠）。调试版客户端按实施计划认运行时环境变量 `SOPHIA_REPORT_URL`，可指到这里做端到端验证。

本地跑服务器版：`npm run build:node` 打出 `dist/server.mjs`，再 `SOPHIA_API_DATA=/tmp/sophia-api SOPHIA_API_ROOT=$PWD ADMIN_TOKEN=change-me-local-only node dist/server.mjs`（听 `127.0.0.1:8787`，限流按 `X-Real-IP` 计，没有就都算一个键）。

## 测试

```sh
make test-server      # 仓库根目录：类型检查 + Worker 一遍 + 服务器一遍 + 打服务器版的包
```

同一批测试跑两遍：

- **Worker**（`vitest.config.ts`）：`@cloudflare/vitest-plugin` 跑在本地 workerd 里，D1、限流绑定、定时任务都是真的（miniflare），两个库的迁移由 `test/apply-migrations.ts` 应用，不需要 Cloudflare 账号。
- **服务器**（`vitest.node.config.ts`）：`cloudflare:test` / `cloudflare:workers` 换成 `test/node/` 下的替身，env 是服务器版的运行环境（临时目录里的真 SQLite 文件）。只有 D1 才报的「读了几行」那组测试跳过（`onNode`）。`test/node/server.test.ts` 只在这一遍跑：真 HTTP 进出、只认 nginx 给的 IP、限流、定时任务时间点、备份、迁移。

## 部署：服务器

所有文件在 `deploy/`：`sophia-api@.service`（systemd 模板，实例 `prod` / `test`）、`nginx-sophia-api.conf`（放 `conf.d/`：限流区、不带 IP 的日志格式）、`nginx-site.conf.in`（每个实例一个站点）、`install.sh`（服务器上跑：装 Node、换代码、重启、写 nginx 站点）、`deploy.sh`（本机跑）。

```sh
cd server && deploy/deploy.sh test     # 先测试实例
cd server && deploy/deploy.sh prod
```

`deploy.sh` 打包 `dist/server.mjs`、连同迁移和 `deploy/` 传到服务器、调 `install.sh`：

- 服务器地址、用户、ssh 密钥从本机 `~/.config/sophia/aliyun.env` 读（`SOPHIA_SERVER_HOST`、`SOPHIA_SERVER_USER`、`SOPHIA_SSH_KEY`），不进仓库。
- 第一次部署某个实例时生成管理口令：存本机钥匙串（服务名 `sophia-api-admin-prod` / `sophia-api-admin-test`，`security find-generic-password -s sophia-api-admin-prod -w` 取），经 ssh 标准输入写进服务器 `/etc/sophia-api/<实例>.env`（600，另有端口：prod 8787、test 8788），不打印。
- Node 固定版本（`install.sh` 里的 `NODE_VERSION`），从 npmmirror 下载，按 `install.sh` 里写死的 sha256（取自 nodejs.org）核对，装在 `/opt/node`。代码在 `/opt/sophia-api/<实例>/`，上一版留在 `.old`；数据在 `/var/lib/sophia-api/<实例>/`（systemd `DynamicUser` + `StateDirectory`，只有这个目录可写），启动时自动跑没跑过的迁移（记在 `d1_migrations`）。
- 重启后本机 `GET /v1/daily` 回 405 才算起来了。
- 冒烟：`deploy/smoke.sh https://api-test.sophiakit.com "$(security find-generic-password -s sophia-api-admin-test -w)"`（每日上报、事件、截图 + 反馈与重发、各错误码、统计页口令与截图）。会写几条带 `smoke` 字样的测试行，线上跑完删掉。
- nginx：只写自己的 `conf.d/sophia-api.conf` 与 `sites-available/<域名>`，官网的配置归 #187。证书还没有时站点只写不启用。

**证书**（每个域名一次，与官网同一套 acme.sh + 阿里云 DNS 验证，续期由 acme.sh 自己的 cron 管；不用 certbot，它会改写配置文件）：

```sh
acme.sh --issue --dns dns_ali -d api.sophiakit.com --keylength ec-256
mkdir -p /etc/nginx/ssl/api.sophiakit.com
acme.sh --install-cert -d api.sophiakit.com --ecc --fullchain-file /etc/nginx/ssl/api.sophiakit.com/fullchain.pem --key-file /etc/nginx/ssl/api.sophiakit.com/key.pem --reloadcmd "systemctl reload nginx"
```

装好证书后再跑一次 `deploy.sh`，站点就会启用。

**限流与上限**：应用内按 IP 每分钟 30 次（与 Worker 同一个数，服务器上真的生效）、另有按 IP 每天的限额（见「收什么」），IP 由 nginx 的 `X-Real-IP` 传入，应用只听回环地址；nginx 另有每 IP 至多 10 个连接、`/admin` 每 IP 每分钟 60 次（突发 400，够一页缩略图），请求体先由 nginx 挡（`/v1/shot` 1400k、其他 64k），应用里再按接口精确判。nginx 只放行 `/v1/` 与 `/admin`，别的路径直接 404；应用拒收请求行里带反斜杠的（`/v1/..\admin` 在 URL 解析里会变成 `/admin`，绕过 `/admin` 的限流）。443 带 HSTS（一年，不含子域）。

**盘的核算**：服务器版每个实例两个库合计至多 1.25 GiB（`SERVER_BUDGETS`）；每天备份一份、留 7 天，备份当天多一份，两个实例最坏约 22.5 GiB，盘空 35G（`test/capacity.test.ts` 把关 ≤ 24 GiB）。

**日志不带 IP**：接收服务两个站点的 nginx 访问日志 `/var/log/nginx/<域名>.access.log` 只有时间、方法、路径、状态、字节数、耗时；站点错误日志只记 `crit`（`error` 级会写客户端 IP）。整机共用的 `/var/log/nginx/error.log`、`access.log`（Ubuntu 默认格式，带 IP）归官网与兜底站点（#187）：没带对域名的请求（直接用 IP 访问、请求行写别的主机）落到兜底站点，记在那里；带对了域名的接收服务请求不会进这两个文件。日志由系统的 logrotate 按天轮转、留 14 天。应用只在未处理异常时往 journald 写一行错误名与消息（`journalctl -u sophia-api@prod`）。

**定时任务与备份**：进程内每天 UTC 03:17 跑与 Worker 同一个保留期清理，随后用 `VACUUM INTO` 把两个库各存一份到 `/var/lib/sophia-api/<实例>/backup/<库>-<日期>.db`，留最近 7 天（所以删掉的数据在备份里还会多留至多 7 天，隐私说明里写了）。两个库开着 `secure_delete`（删掉的内容在库文件里清零），WAL 收尾后截到 64 MiB 以内。机器整个坏掉的兜底是阿里云轻量服务器的快照（免费，每台至多 3 个）：控制台设每周自动快照，发版、改表前手动打一个。

**查库**：`sqlite3 /var/lib/sophia-api/prod/telemetry.db`（服务器上 `apt install sqlite3`）；写操作先停服务或只读打开。

**改表结构**：在 `migrations/`（反馈库 `migrations-feedback/`）加新文件，服务器部署时自动应用；Worker 照下节第 3 步另跑。

## 部署：Worker（旧版本，维护者在场）

所有命令在 `server/` 下执行。每一步都会改线上，先确认再跑。

1. 登录（只需一次，浏览器里点允许）：`npx wrangler login`
2. 建库：`npx wrangler d1 create sophia-telemetry`，把打印出的 `database_id` 填进 `wrangler.jsonc`（替换全 0 的占位），提交。反馈库同样：`npx wrangler d1 create sophia-feedback`，`database_id` 填进 `wrangler.jsonc` 里绑定 `FB` 那一项（替换全 f 的占位），提交。
3. 建表：`npx wrangler d1 migrations apply sophia-telemetry --remote`；反馈库 `npx wrangler d1 migrations apply sophia-feedback --remote`（迁移在 `migrations-feedback/`）
4. 部署：`npx wrangler deploy`，记下打印的 `https://api.<账号子域>.workers.dev`（现在是 `https://api.sophiakit.workers.dev`）。账号子域是整个 Cloudflare 账号共用的（面板 Workers & Pages →「Your subdomain」→ Change 可改，账号下所有 Worker 的地址一起变，新子域的证书要等几分钟）。地址会编进公开版，发版前定下来。
5. 设管理口令（交互输入，不经聊天、不进仓库；Worker 要先存在，所以放在部署之后）：`npx wrangler secret put ADMIN_TOKEN`。统计页没有输错次数限制，口令至少 12 位、字母数字混合。口令没设时统计页对谁都回 401。
6. 验证：无痕窗口打开 `/admin` 应弹登录框、口令错是 401；用上面的 `curl` 发一条每日上报，统计页当天日活 +1；传一张截图再发一条带它的反馈（见「第三段：反馈」的 `curl`），统计页「用户反馈」里有这条和缩略图。定时任务可在 Cloudflare 面板的 Worker → Settings → Triggers 里手动触发一次。验证用的测试行记得删掉（`npx wrangler d1 execute sophia-telemetry --remote --command "…"`）。
7. （2026-10-16 起正式版不再发这里）公开仓库的 Actions 变量 `SOPHIA_REPORT_URL` 现在是 `https://api.sophiakit.com`（服务器）。正式发版流水线在编译期注入它；没注入的构建（开发版、自己编译的）不发任何东西。

改了表结构就在 `migrations/`（反馈库是 `migrations-feedback/`）加新文件（`0002_….sql`），部署前跑第 3 步。

换自有域名：在 Cloudflare 面板给 Worker 加 Custom Domain，再把仓库变量改成新地址、重新打包即可，代码不用改。

## 测试环境

线上一个、测试一个：调试版（`make dev` / `make build`）的每日上报、错误事件与反馈发到**服务器上的测试实例** `https://api-test.sophiakit.com`（`sophia-api@test`，单独的数据目录与口令），测试数据不进线上统计；正式版只发 `https://api.sophiakit.com`。

- 地址**不写进仓库**（Makefile 与本目录都会同步到公开仓库，写进去别人自己编译的也会往这里发）：维护者本机放在 `~/.config/sophia/test-report-url`（一行地址、不带结尾斜杠），`make dev` / `make build` 读它、经 `SOPHIA_TEST_REPORT_URL` 编进调试版。没有这个文件的机器什么都不发。运行时设 `SOPHIA_REPORT_URL` 仍然优先（对本机服务验证用）。
- 部署：`deploy/deploy.sh test`。统计页 `https://api-test.sophiakit.com/admin`，口令在本机钥匙串 `sophia-api-admin-test`。
- 测试库随时可以清空（停服务、删 `/var/lib/sophia-api/test/*.db*`、再起），不需要像线上那样删完测试行再走。
- 2026-10-08 到 10-16 用的测试 Worker `api-test`（`wrangler.jsonc` 的 `env.test`，库 `sophia-telemetry-test`、`sophia-feedback-test`）留着不删，部署方式照旧带 `--env test`；口令在钥匙串 `sophia-report-test-admin`。

## 免费档额度与超额（Worker）

| 项 | 免费档 | 超了会怎样 |
|---|---|---|
| Workers 请求 | 每天 10 万次 | 当天之后的请求直接被拒（客户端发不出去，下次补发每日上报），不出账单 |
| Workers CPU | 每次请求 10 ms | 这次请求失败；统计页与定时任务的查询在 D1 那边算，部署后实测统计页 |
| D1 读 / 写 | 每天读 500 万行、写 10 万行 | 当天的查询报错（接口回 500），不出账单 |
| D1 存储 | 单库 500 MB，单行 2 MB | 写入报错。上报库：每日上报 240 MB、事件 80 MB 两道字节预算兜底（满了淘汰最旧的）；反馈库：截图 384 MiB、文字 32 MiB 两道字节预算兜底。两个库互不影响 |

不开付费档：付费档没有花费上限。建议在 Cloudflare 面板开账单告警。

## 服务器首次部署实测（2026-10-16）

- `sophia-api@prod`、`@test` 在阿里云轻量（上海，x86_64，1.6G 内存）上各占约 35–40 MB；Node v24.22.0。
- `deploy/smoke.sh https://api-test.sophiakit.com <口令>` 全过：每日上报、事件、截图 + 反馈与重发、405 / 404 / 400 / 401、统计页列出反馈与截图。线上只验了不写库的状态码（405 / 404 / 401）与 HTTP 跳 HTTPS。
- 1 MiB 的截图（base64 约 1.4 MB）经公网 0.7 秒收下；超 4 字节回应用的 413 `too_large`。
- nginx 访问日志里没有 IP，错误日志为空；上线几小时内已有扫描器来探 `wp-config.php` 之类，一律 404。
- 证书：acme.sh + 阿里云 DNS 验证，下次续期约 2026-12-15。

## Worker 首次部署实测（2026-10-04）

- 远端 D1：触发器、`INSERT … SELECT … RETURNING`、每日上报覆盖、事件去重与名额、字节计账都与本地一致。
- 限流绑定：免费档部署时接受了 `ratelimits`（部署输出列出 `env.RL`），但同一出口 IP 一分钟内约 280 次请求一次 429 都没有，**实际不起作用**。配置先留着（无害，日后升级或 Cloudflare 改了能直接生效）。目前防写满靠每台每天的事件上限、每天新电脑上限和字节预算；请求总额度（每天 10 万次）没有保护，被刷满只影响当天收数，不出账单。
- 国内网络能否送达 `workers.dev`（spec 风险 1）：2026-10-05 实测不开代理打不开、开代理正常。产品负责人定：先不买域名；要买就在腾讯云买 `.com`（留直接备案的路），交给 Cloudflare 解析、绑到这个 Worker。
- 反馈库（2026-10-05 部署）：764 KB 的 JPEG（base64 约 1 MB）上传约 2.3 秒成功，统计页缩略图与原图都能打开，免费档 CPU 够用；同 id 重发不重复入库；删掉测试行后字节预算自动归零。

## 第三段：反馈

反馈与截图放在**单独的 D1 库** `sophia-feedback`（绑定 `FB`，迁移在 `migrations-feedback/`），和每日上报、事件分开：匿名提交写满它，上报照样能存。上报库里第一段留的空表 `feedback` / `feedback_shot` 不再用，没删（`src/feedback.ts`、`src/retention.ts` 只碰反馈库）。

**两步提交。** 截图在 Sophia 里先缩到长边 1600、转 JPEG，放进小窗就逐张 `POST /v1/shot`（请求体是图的 base64），拿回 `id`；发送时 `POST /v1/feedback` 带上这些 `id`。插入反馈和把截图挂上去在同一个事务里：有一张不合规整条不收，别的截图也不挂；两条反馈同时挂同一张截图只有一条成功。

**截图存 base64 原文。** D1 在 Worker 里绑定、读出 BLOB 都要逐字节转成数字数组，1 MiB 约 20–29 ms，超过免费档每次 10 ms CPU；字符串不用转。所以客户端发 base64 文本，服务端只用一条正则查字符集、按长度算大小、解前 4 个字符查 `FF D8 FF`，原文存进 TEXT 列；统计页取图时再解回二进制（有原生 `Uint8Array.fromBase64` 就用它，否则 `atob` 加一遍循环）。

**反馈幂等。** `id` 由客户端给：同一 `id` 已经存过，就回 200 `{"ok": true}`、什么都不改（不看这次带的内容，也不再挂新截图），所以响应丢了重试不会重复入库，也不会因为截图已挂上而回 `bad_shot`。每次请求生成一个随机 nonce 存进它插入的那一行，挂截图只认这个 nonce：同一 `id` 的两次请求即便同一毫秒并发、各带不同截图，也只有真插进去的那次的截图挂上（`test/feedback.test.ts` 把关）。

| 接口 | 成功 | 失败 |
|---|---|---|
| `POST /v1/shot` | 200 `{"id": "<32 位小写 hex>"}` | 400 `bad_image`（`content-type` 不是 `text/plain`、空的、长度不是 4 的倍数、有 base64 以外的字符（含换行）、补齐号不在末尾、解出来不是 `FF D8 FF` 开头或不到 4 字节）；413 `too_large`（请求体超过 1398104 字节，或解码后超过 1 MiB）；429 `rate_limited`；429 `daily_quota`（这个 IP 当天已存 40 张，服务器版）；503 `busy`（全站当天新截图已到 280 张）；503 `full`（截图预算腾不出地方） |
| `POST /v1/feedback` | 200 `{"ok": true}`（同 `id` 已存过也是这个） | 400 `bad_json`、`bad_shape`、`unknown_field`、`bad_id`、`bad_text`、`bad_shot`（形状不对、超过 3 张、重复、不存在、超过 24 小时、已挂到别的反馈上）、`bad_installId`、`bad_diagnostics`、`bad_version`、`bad_os`、`bad_arch`；413 `too_large`（整条超过 64 KiB）；429 `rate_limited`；429 `daily_quota`（这个 IP 当天已存 10 条，服务器版）；503 `busy`（全站当天反馈已到 200 条）；503 `full`（文字预算删光旧反馈也腾不出）。截图不合规先回 400，其次 429 `daily_quota`，再次才是 503 |

**写不满库。** 和上报库一样，`budget` 表按「各列实际字节 + 每行固定开销」记账（截图按存下的 base64 字节记），由迁移里的触发器在写入、删除时记；固定开销截图每行 5120、反馈每行 3072 字节（实测上界：截图 D1 2184、服务器的 SQLite 4674，见 `migrations-feedback/0002_shot_cost.sql`；反馈 D1 2112；`test/capacity.test.ts` 两边都把关）。

- **截图预算**（Worker 384 MiB、服务器版 576 MiB）：新截图放不下时，先删过期没挂上的截图，再按上传时间删最旧的已挂上反馈的截图，删到刚好够（反馈文字留着）。删光这些也腾不出就一张都不删、回 503 `full`。每天 280 张 × 单张存下至多约 1.34 MiB（约 375 MiB）小于两边的预算，一天刷不满。没到上限、预算也够时只读预算与计数几行；真要淘汰时才另开一个事务扫截图表（免费档按读行数计，`test/shot.test.ts` 把关）。
- **文字预算**（反馈的各列，Worker 32 MiB、服务器版 64 MiB）：满了按收到时间删最旧的反馈（连同它的截图）、删到刚好够再收；删光也腾不出才回 503 `full`。Worker 两项合计约 436 MB，留在单库 500 MB 以内。
- **每天上限**：同一 IP 每天反馈 10 条、截图 40 张（服务器版，见「收什么」）；全站每天（收到时的 UTC 日）新截图 280 张、反馈 200 条，Worker 上限流实际不生效（见上），这是兜底。

**冒烟**（本地 `wrangler dev` 起来之后）：

```sh
printf '\xff\xd8\xff\xe0hello\xff\xd9' | base64 | tr -d '\n' > /tmp/s.b64
curl -s -H 'content-type: text/plain' --data-binary @/tmp/s.b64 http://localhost:8787/v1/shot   # {"id":"…"}
curl -s -H 'content-type: application/json' -d '{"id":"'$(uuidgen | tr -d - | tr A-Z a-z)'","text":"试一下","shots":["<上面的 id>"],"diagnostics":"","version":"0.0.0","os":"macOS 15","arch":"aarch64"}' http://localhost:8787/v1/feedback
```
