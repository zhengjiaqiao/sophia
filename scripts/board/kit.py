"""画板底座：用仓库里真实的 token 与组件样式拼画板，不手写一套会漂的 CSS。

画板（发给产品负责人看的 HTML 页）照这里拼：
- `page()` 出整页：`<meta charset>`（本地 `python3 -m http.server` 预览中文不乱码）、Barlow 等字体、
  内联 `src/tokens.css` + `src/ui/ui.css` + `src/ui/PageHead.css` + `src/App.css`（外壳），再加画板自己的少量样式。
- `window()` 出一扇 1100 宽的应用窗口：真实的侧栏与机面类名（`.app` `.sidebar` `.side-item` `.face`）。
- 组件直接写真实类名（`ss-btn` `ss-tabs` `ss-switch` `ss-chip` …，见 `src/ui/ui.css`）；只有组件库里没有的
  才在 `extra_css` 里手写，并且只用 `var(--…)`。
- 文字元素带 `data-role`（见 `docs/testing/board-audit.md`），发给产品负责人之前在浏览器里跑那页的量测脚本。

用法：
    import sys; sys.path.insert(0, "<repo>/scripts/board"); import kit
    html = kit.page("用量页", kit.window('<h2 class="page-title" data-role="page-title">用量</h2>', active="用量"))

自检：`python3 scripts/board/kit.py <输出.html>` 生成一张示例画板。
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CSS_FILES = ["src/tokens.css", "src/ui/ui.css", "src/ui/PageHead.css", "src/App.css"]
# 应用里字体由 @fontsource 打包；画板是单页，改从 Google Fonts 取同样的字族与字重
FONTS = ('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow:wght@400;500;600;700'
         '&family=Barlow+Condensed:wght@600;700&family=IBM+Plex+Mono:wght@400;500&display=swap">')
NAV = ["Skills", "MCP", "模型", "用量"]

# 画板自己的：窗口外框（应用里是系统窗口，画板里画出来）、`.app` 在应用里是 100vh，画板里随窗口
BOARD_CSS = """
body { margin: 0; padding: 32px; background: var(--surface); font-family: var(--font-ui); color: var(--ink); }
.board-win { position: relative; overflow: hidden; border-radius: 12px; background: var(--shell);
  box-shadow: 0 0 0 1px var(--hairline), 0 12px 32px rgba(28, 28, 26, 0.12); }
.board-win .app { height: 100%; }
.board-lights { position: absolute; top: 14px; left: 20px; display: flex; gap: 8px; z-index: 2; }
.board-lights i { width: 12px; height: 12px; border-radius: 50%; background: var(--ctl-border); }
.board-wordmark { font: 700 26px/1 var(--font-cond); letter-spacing: 0.5px; margin-left: 5px; }
"""


def css(files=()):
    """把仓库里的样式文件拼成一段；去掉 @import（字体另由 FONTS 给，tokens 已在最前面）"""
    out = []
    for f in [*CSS_FILES, *files]:
        text = (ROOT / f).read_text(encoding="utf-8")
        out.append(f"/* ---- {f} ---- */\n" + re.sub(r"^@import [^;]+;\n", "", text, flags=re.M))
    return "\n".join(out)


def page(title, body, *, css_files=(), extra_css=""):
    """整页 HTML。`css_files`：要加的页面样式（如 `src/usage/UsagePage.css`），路径相对仓库根"""
    return ("<!doctype html>\n<html lang=\"zh-Hans\"><head><meta charset=\"utf-8\">"
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
            f"<title>{title}</title>{FONTS}<style>{css(css_files)}\n{BOARD_CSS}\n{extra_css}</style></head>"
            f"<body>{body}</body></html>\n")


def window(face_html, *, active="用量", width=1100, height=720, wid=""):
    """一扇应用窗口：侧栏（选中 `active`）+ 机面，机面里放 `face_html`"""
    items = "".join(
        f'<div class="side-item{" is-on" if n == active else ""}"><button type="button" class="side-item__main">'
        f'<span class="side-item__name">{n}</span></button></div>'
        for n in NAV)
    foot = (f'<div class="side-item{" is-on" if active == "设置" else ""}"><button type="button" class="side-item__main">'
            '<span class="side-item__name">设置</span></button></div>')
    idattr = f' id="{wid}"' if wid else ""
    return (f'<div class="board-win"{idattr} style="width:{width}px;height:{height}px">'
            '<div class="board-lights"><i></i><i></i><i></i></div><div class="app">'
            '<aside class="sidebar"><div class="sidebar__lights"></div>'
            '<div class="sidebar__brand"><span class="board-wordmark">SOPHIA</span></div>'
            f'<nav class="sidebar__nav">{items}</nav><div class="sidebar__foot">{foot}</div></aside>'
            f'<div class="face"><main class="face__scroll">{face_html}</main></div></div></div>')


if __name__ == "__main__":
    demo = window(
        '<div class="page-head"><div class="page-head__lead"><h2 class="page-head__title" data-role="page-title">用量</h2></div></div>'
        '<p class="ss-note" data-role="hint">这是一张示例画板</p>'
        '<button type="button" class="ss-btn" data-role="button">再试一次</button>')
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "board-demo.html")
    out.write_text(page("画板示例", demo), encoding="utf-8")
    print(out)
