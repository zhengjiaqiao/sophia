SHELL := /bin/bash
.PHONY: hooks test test-core test-gateway test-app test-web test-site build-site deploy-site test-server lint build-web dev build format

test: test-core test-gateway test-app lint build-web test-web test-site build-site

test-core:
	cargo test -p sophia-core

test-gateway:
	cargo test -p sophia-gateway

# 应用壳里的纯逻辑（菜单栏面板的定位等）；不启动窗口
test-app:
	cargo test -p sophia --lib

test-web:
	node --test tests/*.test.ts

# 官网（website/，Astro 静态站，spec 2026-10-06-website）：依赖装一次（package-lock 变了才重装）；
# 纯逻辑与构建产物的测试放 website/tests/，用 node:test 跑，不在 tests/ 里
website/node_modules: website/package-lock.json
	cd website && npm ci && touch node_modules

test-site: website/node_modules
	node --test website/tests/*.test.ts

# 构建 + 构建检查：文案缺键、残留 {占位符}、白名单外的域名、hreflang、关 JS 的静态内容（AC9、AC14）
build-site: website/node_modules
	cd website && ASTRO_TELEMETRY_DISABLED=1 npm run typecheck && ASTRO_TELEMETRY_DISABLED=1 npm run build && node scripts/check-site.ts

# 官网发布（#187）：正式地址构建，发到阿里云服务器与 Cloudflare Pages 两份，再核对两边一致。维护者本机跑，见 docs/website-hosting.md
deploy-site:
	website/deploy/deploy.sh publish

# 接收服务（server/）：同一批测试跑两遍——Worker 那一遍在本地 workerd + D1（旧版本还发 workers.dev），
# 服务器那一遍在 Node + SQLite 文件（ADR 0006），再打一次服务器版的包。不连 Cloudflare、不连服务器。不在 make test 里
test-server:
	cd server && npm ci && npx tsc --noEmit && npx vitest run && npx vitest run --config vitest.node.config.ts && npm run --silent build:node

lint:
	cargo fmt --all -- --check
	cargo clippy --workspace --all-targets -- -D warnings
	node scripts/lint-ui.mjs
	node scripts/lint-shell.mjs
	npx eslint --max-warnings 0 src

# 提交前的快检（.githooks/pre-commit）：只跑几秒内跑得完的，完整的 make test 留到开 PR 前。
# 装上：make hooks（git config core.hooksPath .githooks，所有 worktree 共用这一份设置）
hooks:
	git config core.hooksPath .githooks

build-web:
	npm run build

# 开发版换一个应用标识（DEV_CONFIG）：单实例按标识认，开发版与安装版同标识时后开的那个会静默退出
# （spec 2026-10-03-gateway-in-app 设计 §1）。正式打包（.github/workflows/release.yml）不带它
DEV_CONFIG := --config src-tauri/tauri.dev.conf.json

# 调试版的上报与反馈发到测试用的接收服务（服务器上的 api-test 实例，与线上分库，server/README.md「测试环境」）。地址只放在维护者本机的
# ~/.config/sophia/test-report-url，不进仓库：公开仓库里自己编译的拿不到，照旧什么都不发
TEST_REPORT_URL := $(shell cat $(HOME)/.config/sophia/test-report-url 2>/dev/null)

dev:
	SOPHIA_TEST_REPORT_URL=$(TEST_REPORT_URL) npm run tauri dev -- $(DEV_CONFIG)

build:
	SOPHIA_TEST_REPORT_URL=$(TEST_REPORT_URL) npm run tauri build -- --debug $(DEV_CONFIG)

format:
	cargo fmt --all
	npx --no-install prettier --write "src/**/*.{ts,tsx,css}" "website/src/**/*.{ts,css}" "website/tests/**/*.ts"
