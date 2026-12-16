# Coding standards

评审（`/code-review`、交 PR 前）时对照的判断型规则。机械的规则不在这里：它们是测试或 CI 检查（`tests/i18n-*.test.ts`、`crates/core/tests/i18n_literals.rs`、`scripts/lint-ui.mjs`、prettier、clippy），写进代码的检查比写在文档里的规则可靠。

## 前端

- **藏元素靠条件不渲染**，不靠 `hidden` 属性：给自己写了 `display` 的元素上，`hidden` 只是装饰（UA 样式表的 `display: none` 被作者样式的 `display: flex` 压过）。真要用属性，CSS 里要有 `[hidden] { display: none !important }`。
- **程序放的焦点不逐处打补丁**：`el.focus()`（二级页标题、返回时还给入口键、面板弹出、选完文件夹）会被 WebKit 的 `:focus-visible` 当成键盘焦点，画框、唤起提示框。焦点框与焦点提示只看 `src/inputModality.ts`（本窗口最近一次是按键还是指针），CSS 走 `html[data-input="pointer"]`；只供程序放焦点的落点用 `tabIndex={-1}`。
- **flex 容器里的文字空白**：`display: inline-flex` 的按钮里插一个 `<span>` 包专名（`重启 <Plain>Codex</Plain>`），文字被拆成三个匿名 flex item，item 之间的空白被吃掉（渲染成 `删WeiboAP的`）。空格写成 `&nbsp;`，或者别让按钮当 flex 容器。
- **页面 CSS 不写行与悬停带**：列表行、勾选行、菜单项的悬停底由 ui 组件给（`ListRow`、`CheckRow`、`MenuItem`），没有现成行组件的行加 `data-rowband` 钩子；页面级 CSS 只排位置（`tests/models-page.test.ts` 对选模型「已选」行有一条检查，别的页面照同一精神）。
- **新样式先进 DESIGN**：画板照真实组件画；偏离规范先改 `docs/DESIGN.md`，同一个 PR 里写进去。
- **报告里的失败要说给用户**：返回 `SyncReport` 一类报告的命令，撤不成、建不了也照样 `Ok`，失败只写在条目里（`outcome.status === "failed"`，MCP 报告是 `outcome === "failed"`）。调用处只看有没有抛错，就把失败吞了，提示条一句不说；从报告里取出失败条目的原因说出来（如 `skillUndoFailure`）。案例 #561。
- **记住的选择只在用户选的那一刻写**：用户的选择与记忆（记住的项目、选中项、展开与否）在用户动作（点选、快捷键、添加）的处理里写。量出来的宽度、列表、排序这类派生值重算时只影响显示，不回写记忆：effect 依赖派生值、按它改写持久状态，窗口一变、列表一变就悄悄冲掉用户的选择，测试也不容易覆盖到。选择从几处进来、只能在 effect 里认的，以「选中项变了」为唯一触发，派生值变了原样返回（`trackSlot`）。案例 #671：末位记住的项目最初在依赖可放颗数 `limit` 的 effect 里写，窗口一窄，前排的选中项被挤进末位就被记成末位，原来记住的被冲掉，拉宽也回不来。

## 后端

- **错误给人看的一句与技术原文分开**：命令错误 `[code] 一句\n[detail] 原文`（命令层出口 `src-tauri/src/cmd_error.rs`：`t!` 产出的句子原样作一句，io、序列化、第三方原文换成该处的失败句、原文进 `[detail]`；前端 `src/backendError.ts` 的 `parseBackendError` 拆），`ReportEntry.detail` 一类字段只放去隐私后的原文；原因句走文案目录。
- **外部原因只计数，自身错误才带原文上报**：io 错误先分类（`atomicfile::write_failure`、`sync::fail_kind_of`），分得出的按外部异常计数，分不出的 `report::capture_internal`。
- **改用户文件走 `atomicfile` / `jsonedit` / `codex_models::config`**，不另写一份；写 Sophia 自己的 JSON 走 `store::save_json`（已 fsync）。
- **以后才用的路径记原路径，用时再解析**：计划、撤销记录里存的文件夹，记当下 `real_path` 的结果会把还不存在的丢掉（解析不出来），之后才建出来的就看不到；记路径本身，用的时候再读、再解析，经由软链接父目录的也认得出（`skills::scan_dirs`）。案例 #562。

## 测试

- **新行为先有能跑红的测试**：core 用 `TempTree` 搭真实文件树；gateway 用 `Deps` 注入与本机假上游；前端纯逻辑进 `tests/*.test.ts`，组件只做 `render` 字符串断言。
- **真机验证只验单测验不了的**（界面、系统服务、子进程），记在 PR 正文里：做了什么、看到什么、没验什么。
