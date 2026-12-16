#!/usr/bin/env node
// 界面规范检查：把 docs/DESIGN.md（token、原则、视觉语言）与 docs/DESIGN-components.md（组件规格）的
// 硬性约束变成可执行的断言；规则背后的裁决记在 docs/decisions/（2026-12-10 之前的在 docs/DESIGN-decisions.md）。
// 画稿版在 .superpowers/design/lint-artboards.mjs，规则同源。
// 用法：node scripts/lint-ui.mjs [文件或目录...]，不传则检查 src/。
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, extname, relative } from "node:path";
import { pathToFileURL } from "node:url";

/// 唯一的色值来源（V4 的 14 个色 token + 语义色 bad / new / ok + 状态小脸 mood-*，2026-10-09，#628 改五档；ink-edge 随 2026-09-24 物性删除）；tokens.css 之外的地方不许出现字面色值，
/// tokens.css 里也不许出现这之外的值（旧的 #222222 #f2f2f2 #c8c8c8 一写就报）
const TOKENS = new Set([
  "#f4f4f2", // shell
  "#fcfcfb", // face
  "#ffffff", // paper
  "#f2f2ef", // recess
  "#efefec", // surface
  "#e3e3df", // hairline
  "#ededea", // row-line
  "#d4d4cf", // ctl-border
  "#bdbdb7", // ctl-edge
  "#dcdcd7", // track
  "#1c1c1a", // ink
  "#4e4e4a", // ink-mute
  "#6c6c67", // ink-faint
  "#e0652a", // accent
  "#c8372d", // bad
  "#2563d9", // new
  "#2b8f55", // ok
  "#9bddb4", // mood-full
  "#d3e68a", // mood-plenty
  "#ffd45e", // mood-half
  "#ffb07a", // mood-low
  "#ff8f9c", // mood-last（mood-ink 同 ink #1c1c1a，两种外观同值）
  // 深色外观（2026-09-30，tokens.css 的 prefers-color-scheme: dark 块）：同一组 token 的深色值
  "#141413", // shell
  "#1b1b1a", // face
  "#262624", // paper、row-line
  "#121211", // recess
  "#2b2b29", // surface
  "#34342f", // hairline
  "#45453f", // ctl-border
  "#5d5d56", // ctl-edge
  "#3b3b37", // track
  "#ecebe5", // ink
  "#b5b4ad", // ink-mute
  "#94938c", // ink-faint
  "#f0804a", // accent
  "#e5675c", // bad
  "#6c9bf0", // new
  "#5bc284", // ok
  "#7bb18f", // mood-full
  "#abba6f", // mood-plenty
  "#ceab4b", // mood-half
  "#cb8b5f", // mood-low
  "#d0747f", // mood-last
]);
/// Barlow + 苹方，等宽只给 id（DESIGN「Typography › 字族」）。Barlow Condensed 还留在 tokens.css 的 --font-cond 里给官网，
/// 应用界面不用它（no-caps 把关）
const FONTS = ["Barlow", "Barlow Condensed", "IBM Plex Mono"];
/// 圆角随尺寸（DESIGN「Shapes」）：刻线 1、记号与滑块 4、开关槽 5、控件 7、页签槽 10、
/// 面与浮层 12、胶囊 999、圆点 50%，平铺结构 0。2px（旧刻条）、3px、6px、8px、32px 都是旧值
const RADII = new Set(["0", "0px", "1px", "4px", "5px", "7px", "10px", "12px", "999px", "50%"]);
/// 层次 token（DESIGN「Elevation & Depth」）：投影只说离机面多高，四档——凹（recess-*）/ 平（无）/
/// 抬起（raise*，只给键、页签滑块、开关滑块）/ 浮（elev-float）。box-shadow 只能是它们、或它们用逗号连起来
const ELEVATIONS = new Set([
  "var(--recess-tabs)",
  "var(--recess-track)",
  "var(--raise)",
  "var(--raise-hover)",
  "var(--raise-pressed)",
  "var(--raise-ink)",
  "var(--raise-ink-pressed)",
  "var(--elev-float)",
]);
/// 功能性渐变只能从底色过渡到透明（滚动边缘渐隐），不做装饰：机面上从 face，
/// 纸浮层（下拉、选择器）里从 paper，侧栏里从 shell（`+ 项目` 吸底时的上沿）
const FADE_STOPS = new Set(["var(--face)", "var(--paper)", "var(--shell)", "transparent"]);

/// tokens.css 里层次 token 与指示点灯罩色的定义行：只有这几行可以出现 rgba 字面值
const ELEV_DEF =
  /^\s*--(?:elev-float|recess-(?:input|tabs|track)|raise(?:-hover|-pressed|-ink|-ink-pressed)?|accent-halo|sys-key-(?:bg|shadow))\s*:.*$/gm;

/// 指示点的灯罩环（DESIGN-components「指示点 Indicator」）：一圈 2px 同色 14% 的平色环。
/// 它不是层次（不说离机面多高），只许出现在指示点的规则里
const HALO = "0 0 0 2px var(--accent-halo)";
const HALO_SELECTOR = /\.ss-indicator/;

/// 橙＝激活态，形态只有三种：开关刻线、指示点与焦点环（DESIGN「强调色与语义色」，2026-10-08 #313 R8）
const ACCENT_SELECTOR = /\.ss-switch|\.ss-indicator|:focus(?:-visible|-within)?\b/;

/// 按顶层逗号切参数（括号里的逗号不算）
function splitTop(args) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of args) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  parts.push(cur.trim());
  return parts;
}

/// 一个 linear-gradient(...) 的参数是不是只有「方向 + 底色 / 透明 + 位置」
function isEdgeFade(args) {
  const parts = splitTop(args);
  const stops = parts.filter((p) => !/^(to\s|-?[\d.]+(deg|turn|rad)$)/.test(p));
  return (
    stops.length >= 2 &&
    stops.every((p) => {
      const color = p.replace(/\s+(-?[\d.]+(px|%)?|var\(--fade-edge\)|calc\([^)]*\))$/, "").trim();
      return FADE_STOPS.has(color);
    })
  );
}
/// 只有这个文件可以写字面色值
const TOKEN_FILE = "src/tokens.css";

/// 页面里确需写组件内部类（ss-*）的文件，逐个列出并写理由。应当为空：页面要的样子一律经组件参数或公开钩子。
/// 不许通配符
const SS_ALLOW = [];

/// 字号的六档（DESIGN「Typography › 层级」：title 22、section 17、head 16、body 15、caption / button 14、
/// label / count / mono 13；2026-10-08 #313 R3 起 12 不再用、14 给说明），tokens.css 的 --size-* 之外允许直写的数值
const FONT_SIZES = new Set(["22px", "17px", "16px", "15px", "14px", "13px"]);

/// 旧代码的豁免名单。每个任务改完自己的文件就从这里划掉；
/// T10 收口时这个数组必须是空的。不许用通配符——必须逐个文件列出，
/// 否则新写的文件会悄悄落进豁免里。
const LEGACY = [];

/// 文案目录（spec 2026-09-30-language-and-theme R6–R8）：界面文案在 `locales/zh-Hans/<区块>.json`，
/// 代码里写键。文案规则要看得见文案，所以这里读进目录：源码里恰好是键的字符串按它的简体文案算，
/// 目录本身另扫一遍（`lintCatalog`）
const LOCALE_DIR = new URL("../locales/zh-Hans/", import.meta.url);
function loadCatalog() {
  const out = {};
  if (!existsSync(LOCALE_DIR)) return out;
  for (const f of readdirSync(LOCALE_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const part = JSON.parse(readFileSync(new URL(f, LOCALE_DIR), "utf8"));
    for (const [k, v] of Object.entries(part))
      out[k] = {
        file: `locales/zh-Hans/${f}`,
        text: typeof v === "string" ? v : Object.values(v).join("\n"),
      };
  }
  return out;
}
export const CATALOG = loadCatalog();

/// 中日韩文字与全角标点（「」、，：（））：界面文案的标志
const CJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

/// D24 旧词表（DESIGN「文案表达」与「文案旧词表」的「旧」一列，外加同一轮走查改掉的说法）。
/// 「全局」→「用户级」（R3，2026-09-26 按对象组织的导航 spec）
const OLD_WORDS = [
  "写不进",
  "搬不过去",
  "连不上",
  "出来了",
  "探明",
  "顺手",
  "换一把",
  "拿主意",
  "没法",
  "来源管理页",
  "同名被挡",
  "密钥不对",
  "API Key 不对",
  "回滚也没成",
  "删了找不回来",
  "管理网关",
  "全局",
  // 新手提示条与删除原件确认框（#274）：不安抚没担心的事，不说软链接与条数
  "没有改动任何文件",
  "软链接一并删除",
  // MCP 页文案收尾（#306）：「写不过去 / 写到别处 / 写过去」一类口语改「无法 + 动词」
  "写不过去",
  "写到别处",
  "写过去",
  "移不过去",
  "加不过去",
  "改不成",
  "搬不了",
  // MCP 发现页（#307）：不说 JSON
  "粘贴 JSON",
  "从 JSON 添加",
  // MCP、原件位置、skill 文案收尾（#321）：「没动」→「未改动」，「拿掉 / 撤掉」→「移除」，
  // 「认不出 / 认不得」→「无法识别」，「加过去 / 放过去」写明加到哪、移到哪
  "没动",
  "不动",
  "拿掉",
  "撤掉",
  "认不出",
  "认不得",
  "不认得",
  "加过去",
  "放过去",
  "读不出来",
  // 反馈、下载与更新、skill 同步、退出、用量的文案收尾（#333）：状态用「无法 + 动词」，失败句以「失败」结尾，
  // 「没 + 动词」写「未 + 动词」。「没能」「改不了」「读不懂」「用不了」「读不到」「没做」#280 收口时加上（见表末）
  "取不到",
  "放不到",
  "建不了",
  "解不开",
  "挪不进",
  "记不下",
  "收不了",
  "没收下",
  "没传上去",
  "没放回",
  "没挪走",
  "指回去",
  "换回去",
  "没恢复",
  "读到一半",
  "不认识",
  "没成",
  "没链上",
  "没加进",
  // #335 复审：指代写明（不用「那里已有」），不说内部机制（「联网组件」），「下载不下来」写「无法下载」
  "那里已有",
  "联网组件",
  "下载不下来",
  // 提供商只管连接（#341，spec 2026-10-08-models-rework R1）：模型没有「启用」，只有各 agent 的「选」。
  // 单独的「启用」不进表：agents-manager、Claude Code、Sophia 自己的开关还在用它，说的是别的意思
  "启用模型",
  "取消启用",
  // 模型页文案收尾（#344）：「删掉」→「删除」，「读不出」→「读取…失败」，「没写成」→「写入失败」
  "删掉",
  "读不出",
  "没写成",
  // 收口（#280）：模型页、MCP、用量里剩下的口语。「没能 / 用不了 / 读不到 / 读不懂 / 改不了」→「无法 + 动词」或「…失败」，
  // 「没做」→「未完成」，「写进」→「加到 / 写入」。「服务商」「拉取模型」是 #239 已换掉的叫法（模型提供商、获取模型），防回潮。
  // 「网关」→「模型提供商」（#239）；组件陈列的样张一并换掉了示例名。「读不了 / 没选上 / 没改成」→「无法读取 / 选择…失败 / 调整…失败」
  "写进",
  "没能",
  "改不了",
  "读不懂",
  "用不了",
  "读不到",
  "没做完",
  "服务商",
  "拉取模型",
  "网关",
  "读不了",
  "没选上",
  "没改成",
  // 图标放宽（#397）：skill 原件放在哪的文件夹界面上改叫「存放位置」；「原件」这个概念（与链接相对）不变
  "原件位置",
  // 发现页收口（#399）：「装」作动作一律写「安装」；「里面没有」写出是哪里（「这个仓库里没有 skill」）。
  // 只收不会是「安装」一部分的写法（「装哪几个」会误拦「安装哪几个」，不进表）
  "人装",
  "可装的",
  "要装的",
  "已装 ",
  "装得最多",
  "里面没有",
];

export const rules = [
  {
    id: "no-cjk-literal",
    // R8：代码里不写中文字面量，文案进目录、代码写键（t("skills.cell.addTo")）。注释不算；
    // 组件陈列（src/ui/gallery）是给人看组件的样张，不进目录
    desc: "R8 界面文案进 locales/：字符串与 JSX 文本里不写中文（注释、src/ui/gallery 除外）",
    run(src, path) {
      if (path.startsWith("src/ui/gallery/")) return [];
      // 逐行豁免：同一行写 `// i18n-exempt: 理由`（理由必填），给不是文案、却只能写中文的少数几处
      // （如按文字系统切段的字符范围）。与 Rust 那边 tests/i18n_literals.rs 同一个写法
      const kept = src
        .split("\n")
        .map((l) => (/\/\/ i18n-exempt:\s*\S/.test(l) ? "" : l))
        .join("\n");
      return cjkPieces(kept, path);
    },
  },
  {
    id: "color",
    desc: "§1.1 色值只来自 tokens.css 的变量",
    run(src, path) {
      const out = [];
      const isTokenFile = path === TOKEN_FILE;
      // 只看代码与字符串：注释里的 issue 号（`（#117）`、`sophia-dev#117`）不是色值。
      // 色值只有 3 / 6 / 8 位，且 # 前不是字母数字（issue 引用都带前缀词）
      const code = stripComments(src, path);
      for (const m of code.matchAll(
        /(?<![\w#])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g,
      )) {
        const v = m[0].toLowerCase();
        const expanded = v.length === 4 ? "#" + [...v.slice(1)].map((c) => c + c).join("") : v;
        if (!TOKENS.has(expanded)) out.push(`${m[0]} 不是 token 色`);
        else if (!isTokenFile)
          out.push(`${m[0]} 是 token 色，但只有 ${TOKEN_FILE} 能写字面值，别处用 var(--…)`);
      }
      return [...new Set(out)];
    },
  },
  {
    id: "no-color-fn",
    desc: "§1.1 色只来自 token：不出现 oklch / rgb / hsl / 具名色（tokens.css 的层次 token 除外）",
    run(src, path) {
      const out = [];
      const body = path === TOKEN_FILE ? src.replace(ELEV_DEF, "") : src;
      for (const m of body.matchAll(/\b(oklch|rgba?|hsla?|color-mix)\s*\(/g)) out.push(m[1]);
      // SVG 亮度遮罩里的 white / black 不是画在屏上的颜色（白＝留、黑＝挖掉，#488 软链接圆里挖空的链环）：
      // 只在 <mask>…</mask> 里放行这两个词，别处照报
      const named = src.replace(/<mask\b[\s\S]*?<\/mask>/g, (m) =>
        m.replace(/\b(?:fill|stroke)="(?:white|black)"/g, ""),
      );
      for (const m of named.matchAll(
        /(?:color|background(?:Color)?|background-color|borderColor|border-color|stroke|fill)\s*[:=]\s*["']?([a-z]{3,20})["']?\s*[;,"'}]/gi,
      )) {
        const w = m[1].toLowerCase();
        if (["none", "transparent", "inherit", "currentcolor", "initial", "unset"].includes(w))
          continue;
        out.push(`${m[1]}（具名色，用 token 变量）`);
      }
      return [...new Set(out)];
    },
  },
  {
    id: "elevation",
    desc: "层次只用 token：凹 --recess-*、抬起 --raise*、浮 --elev-float（指示点的灯罩环除外）；渐变只做滚动边缘渐隐",
    run(src, path) {
      const out = [];
      // 灯罩环只在指示点的规则块里放行：先认出这些块里的那一句，其余地方照常查
      const code = stripComments(src, path);
      let haloOk = 0;
      for (const m of code.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!m[2].includes(HALO)) continue;
        const selectors = m[1].split(",").map((x) => x.trim());
        if (selectors.every((sel) => HALO_SELECTOR.test(sel))) haloOk++;
      }
      for (const m of src.matchAll(/box-?[Ss]hadow\s*[:=]\s*["']?([^;"'}\n]+)/g)) {
        const v = m[1].trim();
        if (v === "none") continue;
        if (v === HALO && haloOk > 0) {
          haloOk--;
          continue;
        }
        // 组件暴露的变量钩子（默认值仍是层次 token）：var(--key-shadow, var(--raise))
        const hook = /^var\(--[a-z-]+, (var\(--[a-z-]+\))\)$/.exec(v);
        if (hook && ELEVATIONS.has(hook[1])) continue;
        if (!splitTop(v).every((p) => ELEVATIONS.has(p))) out.push(`box-shadow: ${v}`);
      }
      if (/text-?[Ss]hadow\s*[:=]\s*["']?(?!none)/.test(src)) out.push("text-shadow");
      if (/\b(?:radial|conic|repeating-linear)-gradient\s*\(/.test(src)) out.push("装饰性渐变");
      for (const m of src.matchAll(/\blinear-gradient\s*\(((?:[^()]|\([^()]*\))*)\)/g)) {
        if (!isEdgeFade(m[1]))
          out.push(`linear-gradient(${m[1]})（只允许 face / paper → transparent 的边缘渐隐）`);
      }
      if (/filter\s*[:=]\s*["']?[^;"'}]*blur/.test(src)) out.push("blur");
      return out;
    },
  },
  {
    id: "radius",
    desc: "圆角只有 0 / 1 / 4 / 5 / 7 / 10 / 12 / 999px / 50% 或 var(--radius-*)",
    run(src, path) {
      const out = [];
      for (const m of src.matchAll(/border-?[Rr]adius\s*[:=]\s*["']?([^;"'}\n]+)/g)) {
        const v = m[1].trim().replace(/["']$/, "");
        if (/^var\(--radius-[a-z-]+\)$/.test(v)) continue;
        // 组件暴露的变量钩子（默认值仍是圆角 token）：var(--switch-knob-radius, var(--radius-knob))
        if (/^var\(--[a-z-]+, var\(--radius-[a-z-]+\)\)$/.test(v)) continue;
        if (!v.split(/\s+/).every((p) => RADII.has(p))) out.push(v);
      }
      return [...new Set(out)];
    },
  },
  {
    id: "font",
    desc: "只用 Barlow / Barlow Condensed / IBM Plex Mono 三个字族，且 CJK 回退栈要写全",
    run(src, path) {
      const out = [];
      // 两处曾经让这条规则空转：①只认 font-family，而 token 写作 --font-ui
      // ②捕获组在第一个引号处截断，`Barlow, "PingFang SC"` 只捕到 `Barlow, `，
      // 于是正确写法反而被判违规、缺 CJK 回退的反而放过。
      for (const m of src.matchAll(/(?:font-?[Ff]amily|--font-[a-z-]+)\s*[:=]\s*([^;}\n]+)/g)) {
        const decl = m[1].trim().replace(/^["']|["']$/g, "");
        if (decl.startsWith("var(")) continue;
        // 中文字族单抽成 --font-cjk（繁体在 :root:lang(zh-Hant) 上只换它）：只在 tokens.css 里定义，只写中文字族
        if (/^--font-cjk\b/.test(m[0])) {
          if (path !== TOKEN_FILE) out.push("--font-cjk 只在 tokens.css 里定义");
          else if (!m[1].split(",").every((f) => /PingFang|YaHei|JhengHei/.test(f)))
            out.push(`--font-cjk 只写中文字族：${m[1].trim()}`);
          continue;
        }
        const head = decl
          .split(",")[0]
          .trim()
          .replace(/^['"]|['"]$/g, "");
        // 系统字体只给托盘面板（它是系统菜单那一类），只能定义在 tokens.css 的 --font-system 里
        if (head === "-apple-system" && path === TOKEN_FILE) continue;
        if (!FONTS.includes(head) && !["monospace", "inherit", "ui-monospace"].includes(head)) {
          out.push(`${head}（不在 Barlow / Barlow Condensed / IBM Plex Mono 里）`);
        } else if (path === TOKEN_FILE && !/PingFang|YaHei|var\(--font-cjk\)/.test(decl)) {
          // 三个字族都没有中文字形，CJK 回退必须显式写出来（直接写，或经 --font-cjk）
          out.push(`${head} 的回退栈缺 CJK（PingFang SC）`);
        }
      }
      return [...new Set(out)];
    },
  },
  {
    id: "term",
    desc: "§13 文案层不出现 harness",
    run(src, path) {
      return visibleText(src, path).match(/harness/i) ? ["可见文案里出现了 harness"] : [];
    },
  },
  {
    id: "mechanism-words",
    desc: "文案表达：说结果不说机制",
    run(src, path) {
      const text = visibleText(src, path);
      const bad = [
        "操作失败",
        "执行失败",
        "出错了",
        "未知错误",
        "调用失败",
        "请重试",
        "没有需要建立的链接",
      ];
      return bad.filter((w) => text.includes(w));
    },
  },
  {
    id: "old-terms",
    // 用用户的语言（原则 ⑤）：「导入 / 引入」统一成「添加」，「矩阵」说「列表」，
    // 「本体」说「原件」，「撞名」说「同名」，「整目录链走 / 链走」说「整个文件夹是链接」。
    // 画板那边是 lint-artboards.mjs 的同名规则，这里拦代码里的回潮
    desc: "术语：可见文案不说 导入 / 引入 / 矩阵 / 本体 / 撞名 / 整目录链走 / 链走",
    run(src, path) {
      const text = visibleText(src, path);
      return ["导入", "引入", "矩阵", "本体", "撞名", "整目录链走", "链走"].filter((w) =>
        text.includes(w),
      );
    },
  },
  {
    id: "verb-direction",
    // skill 与 agent 的关系用带方向的动词（DESIGN 冲突表「⑥⑧：skill 与 agent 的关系用什么动词」）：
    // 「开启 Claude Code」「关闭 Codex」会被读成操作应用本身，写「加到 X」「从 X 移除」
    desc: "动词：可见文案里「开启 / 关闭 / 已开启 / 未开启」不紧跟 agent 名或图标",
    run(src, path) {
      const text = visibleText(src, path);
      const agent =
        "(?:✳|⎔|Claude|Codex|Cursor|Cline|Gemini|GitHub|Copilot|Amp|Droid|Windsurf|CLAUDE|CODEX|CURSOR|CLINE)";
      const hits = text.match(new RegExp(`(?:开启|关闭)\\s*${agent}`, "g")) || [];
      if (/[已未]开启/.test(text)) hits.push("已开启 / 未开启（改说 已加上 / 未加上）");
      return [...new Set(hits)];
    },
  },
  {
    id: "single-char-action",
    // 按钮与文字链不用单字（「改」读起来像半句话，写「编辑」）。图标键以提示框文字计
    desc: "动作：按钮 / 文字链的可见文字、图标键的 title 不是单个汉字",
    run(src, path) {
      const code = stripComments(src, path);
      const out = [];
      for (const m of code.matchAll(
        /<(Button|IconButton|button|a)\b[^>]*>\s*([\u4e00-\u9fff])\s*<\/\1>/g,
      ))
        out.push(`<${m[1]}>${m[2]}`);
      for (const m of code.matchAll(
        /<(?:IconButton|Button)\b[^>]*\btitle=["']([\u4e00-\u9fff])["']/g,
      ))
        out.push(`title=${m[1]}`);
      // 文案进目录后，按钮里写的是 {t("键")}、title={t("键")}：按键查出文案再看是不是单字
      const single = (key) => {
        const text = CATALOG[key]?.text;
        return text && /^[\u4e00-\u9fff]$/.test(text) ? text : null;
      };
      for (const m of code.matchAll(
        /<(Button|IconButton|button|a)\b[^>]*>\s*\{\s*t\(\s*"([^"]+)"\s*\)\s*\}\s*<\/\1>/g,
      ))
        if (single(m[2])) out.push(`<${m[1]}>${single(m[2])}`);
      for (const m of code.matchAll(
        /<(?:IconButton|Button)\b[^>]*\btitle=\{\s*t\(\s*"([^"]+)"\s*\)\s*\}/g,
      ))
        if (single(m[1])) out.push(`title=${single(m[1])}`);
      return [...new Set(out)];
    },
  },
  {
    id: "no-weight-700",
    // Barlow 只打包 400 / 500 / 600（tokens.css 的 @fontsource 引入）：写 700 / bold 会让浏览器拿 600 去合成假粗体。
    // 页面名、页签原来的 700 在 2026-10-08 #313 R2 收成 title 600 / 页签 500
    desc: "字重只有 400 / 500 / 600：不出现 font-weight: 700 / 800 / 900 / bold / bolder",
    run(src, path) {
      const code = stripComments(src, path);
      const n = (
        code.match(
          /font-weight\s*:\s*(?:[789]00|bold(?:er)?)\b|fontWeight\s*:\s*["']?(?:[789]00|bold(?:er)?)\b/g,
        ) || []
      ).length;
      return n ? [`${n} 处 700 及以上的字重`] : [];
    },
  },
  {
    id: "caption-faint",
    // 三级文字（2026-10-08 #313 R1）：说明 14 / 400 ink-faint。说明原用 ink-mute，和墨色的行名几乎一样黑，层次是平的。
    // 按类名认说明句：BEM 元素名是 __note / __hint / __lede，或灰字一句 .ss-note。__sub 不算：提示条两行的路径、
    // 菜单项的副行照规范是 13 ink-mute（DESIGN-components「提示条」「菜单」）
    desc: "说明句（类名 __note / __hint / __lede、.ss-note）不用 ink-mute，用 ink-faint",
    run(src, path) {
      if (!path.endsWith(".css")) return [];
      const code = stripComments(src, path);
      const out = [];
      for (const m of code.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/(?<![-\w])color\s*:\s*var\(--ink-mute\)/.test(m[2])) continue;
        for (const sel of m[1].split(",").map((x) => x.trim())) {
          const last =
            sel
              .split(/\s+|>|\+|~/)
              .filter(Boolean)
              .pop() ?? "";
          if (/__(?:note|hint|lede)(?![-\w])|\.ss-note(?![-\w])/.test(last)) out.push(sel);
        }
      }
      return out;
    },
  },
  {
    id: "framed-tag",
    // 有框的都能点：不可点的标签是纯文字（强 ink 600 / 弱 ink-mute 400），
    // 旧方标签的写法是 padding 1px 6px + 1px 描边，同一条规则块里两样都有就报
    desc: "有框的都能点：不可点的标签不带框（旧方标签 padding 1px 6px + border）",
    run(src, path) {
      const code = stripComments(src, path);
      const out = [];
      for (const m of code.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const body = m[2];
        if (/padding\s*:\s*1px 6px/.test(body) && /border\s*:\s*1px (?!none)/.test(body))
          out.push(m[1].trim());
      }
      return out;
    },
  },
  {
    id: "accent-scope",
    // 橙＝激活态（2026-10-08 #313 R8），形态只有开关刻条、指示点与焦点环三种。
    // 用在按钮、文字、选中块、格点、图标上都是又一种意思（⑤）
    desc: "橙：var(--accent) 只出现在开关（.ss-switch…）、指示点（.ss-indicator，侧栏 agent 名后）与焦点（:focus / :focus-visible / :focus-within）的规则里；灯罩色 var(--accent-halo) 只在指示点上",
    run(src, path) {
      if (!/var\(--accent(?:-halo)?\)/.test(src)) return [];
      if (!path.endsWith(".css"))
        return [
          "组件代码里直接用了 var(--accent) / var(--accent-halo)（用 <Switch> / <Indicator>）",
        ];
      const code = stripComments(src, path);
      const out = [];
      for (const m of code.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const accent = m[2].includes("var(--accent)");
        const halo = m[2].includes("var(--accent-halo)");
        if (!accent && !halo) continue;
        const selectors = m[1].split(",").map((x) => x.trim());
        for (const sel of selectors) {
          if (accent && !ACCENT_SELECTOR.test(sel)) out.push(sel);
          else if (halo && !HALO_SELECTOR.test(sel)) out.push(`${sel}（灯罩色只给指示点）`);
        }
      }
      return out;
    },
  },
  {
    id: "no-web-link",
    // DESIGN「光标与文字选取」「按钮」：全应用一律箭头光标、没有下划线——手形与下划线是网页超链接的语言，
    // 离开 Sophia 只由浅键末尾的 ↗ 说（2026-09-25 外链并入浅键）
    desc: "光标与下划线：不出现 cursor: pointer、text-decoration: underline（含 JSX 的 style 写法）",
    run(src, path) {
      const code = stripComments(src, path);
      const out = [];
      const pointer = (code.match(/cursor\s*:\s*["']?pointer\b/g) || []).length;
      if (pointer) out.push(`${pointer} 处 cursor: pointer（一律箭头）`);
      const underline = (
        code.match(/text-?[Dd]ecoration(?:-line|Line)?\s*:\s*["']?[^;"'}\n]*\bunderline\b/g) || []
      ).length;
      if (underline) out.push(`${underline} 处下划线（离开 Sophia 由浅键的 ↗ 说）`);
      return out;
    },
  },
  {
    id: "no-retired-ui",
    // 阶段 3 收口（2026-09-25）：外链变体 `external` 并入浅键后已删；浅键只经 <Button variant="quiet"> 画
    // （组件自动带 ↗），页面里不直写 `ss-btn--quiet` 类名；`▸ / ▾` 展开记号（Disclosure）换成了抽屉拉手；
    // 界面上的 ✓ 一律是 IconTick 图形，文案里不写字体 ✓ 字符
    desc: '已删的写法：variant="external"、ss-btn--external、页面直写 ss-btn--quiet、Disclosure / mx-disclosure、文案里的 ✓ ▸ ▾',
    run(src, path) {
      const code = stripComments(src, path);
      const out = [];
      if (/variant\s*=\s*\{?\s*["']external["']/.test(code))
        out.push('variant="external"（写 variant="quiet"）');
      if (/ss-btn--external/.test(code)) out.push("ss-btn--external");
      if (!path.startsWith("src/ui/") && /ss-btn--quiet/.test(code))
        out.push('页面里直写 ss-btn--quiet（用 <Button variant="quiet">）');
      if (/\bDisclosure\b|mx-disclosure/.test(code))
        out.push("Disclosure / mx-disclosure（用 DrawerHandle + Drawer）");
      const text = visibleText(src, path);
      if (text.includes("✓")) out.push("文案里的字体 ✓（用 IconTick）");
      if (text.includes("▸")) out.push("文案里的 ▸（用 DrawerHandle）");
      // 下拉记号是统一的线形箭头 IconChevronDown（字形随字体变、粗细对不上）
      if (text.includes("▾")) out.push("文案里的 ▾（用 IconChevronDown / DrawerHandle）");
      return out;
    },
  },
  {
    id: "no-caps",
    // 界面文字一律原样（2026-10-08 #313 R4，DESIGN「一律原样，不大写」）：窄体大写在中文界面里只落在
    // 几个拉丁词上，一页半窄体半苹方，是「拘谨」的大头。所以不写大写变换、不写非 0 字距、不用窄体
    // （--font-cond 只留给官网；字标是 SVG 资产，不是字）。取代原来「只经 Cap」的 cap-only
    desc: "不出现 text-transform: uppercase、非 0 letter-spacing 与 var(--font-cond)",
    run(src, path) {
      if (path === TOKEN_FILE) return [];
      const code = stripComments(src, path);
      const out = [];
      if (/text-transform\s*:\s*uppercase|textTransform\s*:\s*["']uppercase["']/.test(code))
        out.push("大写变换");
      for (const m of code.matchAll(
        /(?:letter-spacing|letterSpacing)\s*[:=]\s*["']?([^;"'}\n,]+)/g,
      )) {
        const v = m[1].trim();
        if (!/^(0|0px|normal|inherit)$/.test(v)) out.push(`字距 ${v}`);
      }
      if (/var\(--font-cond\)/.test(code)) out.push("窄体 var(--font-cond)");
      return [...new Set(out)];
    },
  },
  {
    id: "no-lower",
    // 小写变换是 V4 一度用过、已撤回的做法：界面文字一律原样，大写小写都不变换
    desc: "不出现小写变换（text-transform 取 lower 开头的值）",
    run(src, path) {
      const code = stripComments(src, path);
      const n = (code.match(/text-?[Tt]ransform\s*[:=]\s*["']?lower/g) || []).length;
      return n ? [`${n} 处小写变换`] : [];
    },
  },
  {
    id: "copy-register",
    // DESIGN「文案表达 › 怎么说」（D24）的旧词表：状态词与失败原因用「无法 + 动词」，句子写完整，
    // 不指向已删的页面。表左列写回界面字符串即报错（注释与标识符不算）
    desc: "D24 文案表达：界面字符串里不出现旧词",
    run(src, path) {
      const text = visibleText(src, path);
      return OLD_WORDS.filter((w) => text.includes(w)).map((w) => `「${w}」`);
    },
  },
  {
    id: "mcp-no-sync",
    // 「同步」是双向词。MCP 页只新增、从不覆盖也不删除，用它会骗人
    // （docs/specs/2026-09-21-ui-rebuild-mcp.md 的 R3 / AC7）。
    // 只管 MCP 那几个文件：skill 页的「自动同步」是名副其实的双向维护，不受此限。
    // 公共词（common.json）MCP 页也引用：2026-10-11 #503 之前 MCP 页面头的「自动同步」就放在那里绕过了这条，
    // 所以公共词一并管（skill 专用的说法写进 skills.json）。
    // 例外（#646，产品负责人看画板定）：配置文件页照存放位置页改，节头「自动同步到」、菜单「以后新出现的服务同步到」与
    // 「没有别家可同步」那一组（`sources.mcpSync.*`）说同步——同存放位置页，只管以后新出现的，在某家删除的不再加回。
    // 只放行这一组键，别的 MCP 文案照旧不说
    desc: "MCP 页的文案不出现「同步」（R3；#646 配置文件页节头那一组除外）",
    run(src, path, key) {
      if (key?.startsWith("sources.mcpSync.")) return [];
      // 来源行与添加来源页 skill 与 MCP 共用一套文案文件，一并管
      const mcp =
        /^src\/[Mm]cp[A-Za-z]*\.(tsx|ts|css)$/.test(path) ||
        /^src\/pages\/(sourcesModel\.ts|sourcesView\.ts)$/.test(path) ||
        /^locales\/[^/]+\/(mcp|sources|common)\.json$/.test(path);
      if (!mcp) return [];
      return visibleText(src, path).includes("同步") ? ["MCP 页的可见文案里出现了「同步」"] : [];
    },
  },
  {
    id: "ss-outside-ui",
    // 组件的内部类（`ss-` 开头）只归组件库：页面要的样子经组件的参数或公开钩子
    // （data-checkrow、data-drawer-row、data-rowband、data-flash、data-hint、data-footer）拿，不直写、不覆盖。
    // 2026-09-26 第四波收口：四路迁完后页面里已经一个都没有，这条防回潮
    desc: "页面（src/ui/ 之外）不写组件的内部类 ss-*：字符串里、CSS 选择器里都不行（用组件参数或公开钩子）",
    run(src, path) {
      if (path.startsWith("src/ui/") || SS_ALLOW.includes(path)) return [];
      const code = stripComments(src, path);
      const hits = code.match(/(?<![\w-])ss-[a-z][\w-]*/g) ?? [];
      return [...new Set(hits)];
    },
  },
  {
    id: "svg-outside-ui",
    // 图形只有一套词表（src/ui/icons.tsx、StateDot、AgentIcon、Spinner）；标志资产在 src/brand/
    desc: "页面（src/ui/、src/brand/ 之外）不写 <svg（用 ui 的图标词表）",
    run(src, path) {
      if (path.startsWith("src/ui/") || path.startsWith("src/brand/")) return [];
      return /<svg\b/.test(stripComments(src, path)) ? ["<svg（用 icons.tsx 里的图标）"] : [];
    },
  },
  {
    id: "no-native-title",
    // 原生 title 只要在 DOM 上，悬停就弹系统灰框（位置不受控、无法排版），和墨色提示框同时出或单独出都不对
    // （DESIGN-components「提示框 Tooltip」，2026-10-06 产品负责人真机看到模型片弹灰框）。
    // 提示一律经 Tooltip / TruncTip，读屏走 aria-label / aria-describedby。
    // 只管小写的 HTML 标签（组件的 title 参数交给内部 Tooltip，不算）；属性跨行写也找得到
    desc: "界面不写原生 title：小写 HTML 标签上不出现 title=、svg 里不放 <title>（提示用 Tooltip / TruncTip，读屏用 aria-label）",
    run(src, path) {
      if (!path.endsWith(".tsx")) return [];
      return nativeTitleTags(stripComments(src, path));
    },
  },
  {
    id: "spacing-token",
    // 间距档位（tokens.css「间距」）写成字面量就绕过了 token：改档位时漏改的正是它们。
    // 只管外距、内距与间隙；负值（几何补偿：抵掉外扩的悬停带、让图标键对齐内边距）不算，1px 线不在档位里
    desc: "间距 4 / 8 / 12 / 16 / 18 / 24 / 48px 用 var(--space-*)，不写字面量（负值的几何补偿除外）",
    run(src, path) {
      const out = [];
      const code = stripComments(src, path);
      const literal = (value) =>
        [...value.matchAll(/(^|[^\w.-])(4|8|12|16|18|24|48)px\b/g)].map((m) => `${m[2]}px`);
      if (path.endsWith(".css")) {
        for (const m of code.matchAll(
          /(?:^|[;{\s])((?:margin|padding)(?:-[a-z-]+)?|gap|row-gap|column-gap)\s*:\s*([^;{}]+)/g,
        ))
          for (const v of literal(m[2])) out.push(`${m[1]}: ${m[2].trim()}（${v}）`);
        return [...new Set(out)];
      }
      for (const block of code.matchAll(/style=\{\{([\s\S]*?)\}\}/g))
        for (const m of block[1].matchAll(
          /\b((?:margin|padding)[A-Za-z]*|gap|rowGap|columnGap)\s*:\s*(["'`]?)([^,}\n]+?)\2\s*(?:[,}\n]|$)/g,
        )) {
          const v = m[3].trim();
          if (/^(4|8|12|16|18|24|48)$/.test(v)) out.push(`${m[1]}: ${v}（${v}px）`);
          else for (const x of literal(v)) out.push(`${m[1]}: ${v}（${x}）`);
        }
      return [...new Set(out)];
    },
  },
  {
    id: "z-index-token",
    // 层只有一条梯子（tokens.css「层」）：页面的吸顶层写成相对 --z-pushed 的 calc
    desc: "z-index 只许 var(--z-*) 或基于它的 calc",
    run(src, path) {
      const out = [];
      const code = stripComments(src, path);
      const ok = (v) =>
        /^var\(--z-[a-z-]+\)$/.test(v) ||
        (/^calc\(/.test(v) &&
          /var\(--z-[a-z-]+\)/.test(v) &&
          /^[\s\d().+*/-]*$/.test(v.replace(/var\(--z-[a-z-]+\)/g, "").replace(/^calc/, "")));
      for (const m of code.matchAll(/z-index\s*:\s*([^;}\n]+)/g)) {
        const v = m[1].trim();
        if (!ok(v)) out.push(`z-index: ${v}`);
      }
      for (const m of code.matchAll(/\bzIndex\s*:\s*(["'`]?)([^,}\n]+?)\1\s*[,}\n]/g)) {
        const v = m[2].trim();
        if (!ok(v)) out.push(`zIndex: ${v}`);
      }
      return [...new Set(out)];
    },
  },
  {
    id: "font-size-token",
    // 字号只有六档（DESIGN「Typography › 层级」）；例外只有两处：首字母方块里的单个字母 11（方块只有 14），
    // 用量页的菜单栏预览里两行叠放的 9 / 10 / 11——它画的是系统菜单栏，字号跟菜单栏的三档走（spec 2026-09-26-menubar-usage R9）
    desc: "字号只许 var(--size-*) 或 22 / 17 / 16 / 15 / 14 / 13px（首字母方块 .ss-mark__box 的 11px、菜单栏预览 .usage-preview__nums 的 9 / 10 / 11px 除外）",
    run(src, path) {
      const out = [];
      const code = stripComments(src, path);
      const ok = (v, sel = "") =>
        /^var\(--size-[a-z]+(?:-[a-z]+)*\)$/.test(v) ||
        // 组件暴露的变量钩子（默认值仍是字号 token）：var(--key-size, var(--size-caption))
        /^var\(--[a-z-]+, var\(--size-[a-z]+(?:-[a-z]+)*\)\)$/.test(v) ||
        v === "inherit" ||
        FONT_SIZES.has(v) ||
        (v === "11px" && /\.ss-mark__box\b/.test(sel)) ||
        (/^(9|10|11)px$/.test(v) && /\.usage-preview__nums\b/.test(sel));
      if (path.endsWith(".css")) {
        for (const block of code.matchAll(/([^{}]+)\{([^{}]*)\}/g))
          for (const m of block[2].matchAll(/font-size\s*:\s*([^;}\n]+)/g)) {
            const v = m[1].trim();
            if (!ok(v, block[1])) out.push(`${block[1].trim()}：font-size: ${v}`);
          }
        return [...new Set(out)];
      }
      for (const m of code.matchAll(/\bfontSize\s*:\s*(["'`]?)([^,}\n]+?)\1\s*[,}\n]/g)) {
        const raw = m[2].trim();
        const v = /^\d+$/.test(raw) ? `${raw}px` : raw;
        if (!ok(v)) out.push(`fontSize: ${raw}`);
      }
      return [...new Set(out)];
    },
  },
];

/// 把源码切成代码、字符串、注释三种：注释换成等长的空格（换行保留，行号不变），字符串原样留在代码里，
/// 另收一份字符串的内容（模板字符串只收 `${…}` 之外的文字）。
///
/// 为什么不用正则：按引号成对取字符串时，行尾注释里的一个反引号（`// 见 \`Tooltip\``）会让配对错位，
/// 从那里到下一个反引号之间的整段代码被当成「文案」误报；只认整行注释的写法又放过了行尾注释里的词。
/// 这里逐字走一遍：字符串里的 `//` 不是注释，注释里的引号不开字符串，正则字面量（`/["']/`）整段跳过。
/// CSS 只有块注释，`//` 可能是 url 的一部分，不当注释
export function scanSource(src, path = "x.tsx") {
  if (path.endsWith(".css")) {
    const code = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
    const strings = [...code.matchAll(/"([^"\n]*)"|'([^'\n]*)'/g)].map((m) => m[1] ?? m[2]);
    return { code, strings, regexes: [] };
  }
  const n = src.length;
  const strings = [];
  const regexes = []; // 正则字面量的内容（拿来比对界面文字的正则也是文案耦合）
  let out = "";
  let last = ""; // 最近一个非空白的代码字符：判断 `/` 是除号还是正则字面量的开头
  let i = 0;
  const blank = (text) => text.replace(/[^\n]/g, " ");
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      const end = src.indexOf("\n", i);
      const stop = end < 0 ? n : end;
      out += blank(src.slice(i, stop));
      i = stop;
      continue;
    }
    if (c === "/" && d === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? n : end + 2;
      out += blank(src.slice(i, stop));
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < n && src[k] !== c && src[k] !== "\n") k += src[k] === "\\" ? 2 : 1;
      strings.push(src.slice(i + 1, k));
      out += src.slice(i, k + 1);
      i = k + 1;
      last = c;
      continue;
    }
    if (c === "`") {
      let k = i + 1;
      let part = "";
      while (k < n && src[k] !== "`") {
        if (src[k] === "\\") {
          part += src.slice(k, k + 2);
          k += 2;
        } else if (src[k] === "$" && src[k + 1] === "{") {
          strings.push(part);
          part = "";
          let depth = 1;
          k += 2;
          while (k < n && depth > 0) {
            if (src[k] === "{") depth++;
            else if (src[k] === "}") depth--;
            k++;
          }
        } else {
          part += src[k];
          k++;
        }
      }
      strings.push(part);
      out += src.slice(i, k + 1);
      i = k + 1;
      last = "`";
      continue;
    }
    const regexStart =
      c === "/" &&
      (last === "" ||
        "(,=:[!&|?{};+-*%~^".includes(last) ||
        /(?:=>|\breturn)$/.test(out.trimEnd()));
    if (regexStart) {
      let k = i + 1;
      let inClass = false;
      while (k < n && src[k] !== "\n") {
        if (src[k] === "\\") {
          k += 2;
          continue;
        }
        if (src[k] === "[") inClass = true;
        else if (src[k] === "]") inClass = false;
        else if (src[k] === "/" && !inClass) break;
        k++;
      }
      regexes.push(src.slice(i + 1, k));
      out += src.slice(i, k + 1);
      i = k + 1;
      last = "/";
      continue;
    }
    out += c;
    if (!/\s/.test(c)) last = c;
    i++;
  }
  return { code: out, strings, regexes };
}

/// 小写 HTML 标签（`<span`、`<div`……）的属性区里直接写了 `title=` 的，返回 `<标签 title=>（第 N 行）`；
/// svg 里的 `<title>` 元素同样报（悬停也弹系统灰框）。
/// 从 `<标签名` 往后走到属性区结束的 `>`：花括号里（`{a > b}`、`style={{…}}`）与字符串里的 `>` 不算，
/// 所以属性分几行写、表达式里带比较号都找得到；只看花括号外的 `title=`，`{...{ title }}` 这种不在此列
export function nativeTitleTags(code) {
  const out = [];
  for (const m of code.matchAll(/<([a-z][\w-]*)(?=[\s/>])/g)) {
    let depth = 0;
    let quote = null;
    let attrs = "";
    for (let i = m.index + m[0].length; i < code.length; i++) {
      const c = code[i];
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = null;
        if (depth === 0) attrs += " ";
        continue;
      }
      if (c === '"' || c === "'" || c === "`") {
        quote = c;
        if (depth === 0) attrs += " ";
        continue;
      }
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) break;
      attrs += depth === 0 && c !== "}" ? c : " ";
    }
    const line = code.slice(0, m.index).split("\n").length;
    if (/(^|\s)title\s*=/.test(attrs)) out.push(`<${m[1]} title=>（第 ${line} 行）`);
    // svg 里的 <title> 子元素悬停同样弹系统灰框
    if (m[1] === "title") out.push(`<title>（第 ${line} 行）`);
  }
  return out;
}

/// 去掉注释的源码（字符串原样）：各条规则都在它上面找
export function stripComments(src, path) {
  return scanSource(src, path).code;
}

/// 取可见文案：JSX 文本节点与字符串字面量，**只留含中文的**。
///
/// 两条理由：①CLAUDE.md 约定「注释与 UI 文案中文，标识符英文」，所以含中文
/// 就是文案、不含就是标识符；②不这么滤的话，`invoke<Harness[]>("list_harnesses")`
/// 这种命令名和泛型会被当成文案报出来——而 §13 明确说代码标识符保持 harness。
/// 注释里的词也不算违规，那是给读代码的人看的。
export function visibleText(src, path = "x.tsx") {
  // 源码里恰好是目录键的字符串（t("skills.cell.addTo")、键表里的值）按它的简体文案算
  return textPieces(src, path)
    .map((t) => CATALOG[t]?.text ?? t)
    .filter((t) => t.length >= 2 && /[一-鿿]/.test(t))
    .join("\n");
}

/// 字符串字面量与 JSX 文本节点，原样（不滤、不换键）
function textPieces(src, path) {
  const { code, strings } = scanSource(src, path);
  // JSX 文本节点：`[^<>{}]` 不排除换行，所以跨行的整块也能取到。
  // 曾经这里带着 \n，于是 `>\n  操作失败\n<` 这种被整段漏掉——
  // 三条文案规则（term / mechanism-words / mcp-no-sync）一起失效，
  // 而漏检是静默的：lint 报零违规，人就以为过了。
  // 字符串先挖掉再找：字符串里的 `>` `<`（`"a > b"`）不该拼出一段「文本节点」
  const jsx = path.endsWith(".css")
    ? []
    : [
        ...code
          .replace(/"[^"\n]*"|'[^'\n]*'|`[^`]*`/g, (m) => m.replace(/[^\n]/g, " "))
          .matchAll(/>([^<>{}]+?)</gs),
      ].map((m) => m[1]);
  return [...strings, ...jsx];
}

/// 含中文的字面量片段（去首尾空白、去重，最多列 5 段）
function cjkPieces(src, path) {
  // 正则字面量里的中文也算：比对后端原因句、判断「是不是中文」的正则，换了语言就失效
  const regexes = scanSource(src, path).regexes.map((r) => `/${r}/`);
  const all = [
    ...new Set(
      [...textPieces(src, path), ...regexes].map((t) => t.trim()).filter((t) => CJK.test(t)),
    ),
  ];
  const shown = all.slice(0, 5).map((t) => (t.length > 24 ? `${t.slice(0, 24)}…` : t));
  return all.length > 5 ? [...shown, `…另有 ${all.length - 5} 段`] : shown;
}

/// 目录里的每条文案过一遍文案规则（术语、旧词、机制词……）。报错位置写成「文件 › 键」
const COPY_RULES = [
  "term",
  "mechanism-words",
  "old-terms",
  "verb-direction",
  "no-retired-ui",
  "copy-register",
  "mcp-no-sync",
];
export function lintCatalog(catalog = CATALOG) {
  const out = [];
  for (const [key, { file, text }] of Object.entries(catalog)) {
    const src = JSON.stringify(text);
    for (const r of rules.filter((r) => COPY_RULES.includes(r.id))) {
      const hits = r.run(src, file, key);
      if (hits.length) out.push({ where: `${file} › ${key}`, rule: r, hits });
    }
  }
  return out;
}

function walk(p, acc = []) {
  if (statSync(p).isDirectory()) {
    for (const e of readdirSync(p)) walk(join(p, e), acc);
  } else if ([".tsx", ".ts", ".css"].includes(extname(p)) && !p.endsWith(".d.ts")) {
    acc.push(p);
  }
  return acc;
}

/// 查一个文件：返回命中的规则与各自的违规（没有就空数组）
export function lintSource(src, path) {
  return rules.map((r) => [r, r.run(src, path)]).filter(([, v]) => v.length);
}

function main() {
  const args = process.argv.slice(2);
  const roots = args.length ? args : ["src"];
  const files = roots.flatMap((r) => (existsSync(r) ? walk(r) : []));

  let errs = 0;
  let skipped = 0;
  for (const f of files.sort()) {
    const path = relative(process.cwd(), f);
    if (LEGACY.includes(path)) {
      skipped++;
      continue;
    }
    const src = readFileSync(f, "utf8");
    const hits = lintSource(src, path);
    if (hits.length === 0) continue;
    console.log(`\x1b[33m•\x1b[0m ${path}`);
    for (const [r, v] of hits) {
      errs += v.length;
      console.log(`   \x1b[31m✗\x1b[0m ${r.id}  ${r.desc}`);
      for (const x of v) console.log(`       ${x}`);
    }
  }

  if (args.length === 0) {
    for (const { where, rule, hits } of lintCatalog()) {
      errs += hits.length;
      console.log(`\x1b[33m•\x1b[0m ${where}`);
      console.log(`   \x1b[31m✗\x1b[0m ${rule.id}  ${rule.desc}`);
      for (const x of hits) console.log(`       ${x}`);
    }
  }

  const checked = files.length - skipped;
  if (errs === 0)
    console.log(
      `\x1b[32m✓\x1b[0m 界面规范：${checked} 个文件零违规${skipped ? `（${skipped} 个旧文件暂时豁免）` : ""}`,
    );
  else
    console.log(
      `\n${errs} 个违规，检查了 ${checked} 个文件${skipped ? `，豁免 ${skipped} 个` : ""}`,
    );

  if (skipped > 0 && args.length === 0) {
    console.log(
      `\x1b[33m!\x1b[0m 豁免名单还剩 ${skipped} 个文件，T10 收口时必须清空：\n   ${LEGACY.join("\n   ")}`,
    );
  }
  process.exit(errs ? 1 : 0);
}

// 被 import（tests/lint-ui.test.ts）时不跑
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
