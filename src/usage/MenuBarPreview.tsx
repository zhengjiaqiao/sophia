import trayIcon from "../../src-tauri/icons/tray.png";
import type { MenuBarView } from "../types.ts";
import { AgentIcon } from "../ui/index.ts";

/// 菜单栏的样子（与真实菜单栏同一份文字，后端算好）：Sophia 图标 + 每项的标志与数字，
/// 两行叠放时上下两行；读数过期的那段变淡。
/// 图标是单色模板图（只有黑 + alpha）：同菜单栏由系统着色，这里拿它作蒙版、填当前字色，深色下随字变浅（#472）
export function MenuBarPreview({ menuBar }: { menuBar: MenuBarView }) {
  const mask = `url("${trayIcon}")`;
  return (
    <span className="usage-preview">
      <span
        className="usage-preview__icon"
        aria-hidden="true"
        style={{ maskImage: mask, WebkitMaskImage: mask }}
      />
      {menuBar.segments.map((seg) => (
        <span key={seg.key} className={`usage-preview__seg${seg.stale ? " is-stale" : ""}`}>
          <AgentIcon id={seg.brand} name={seg.name} size={12} />
          <span
            className={`usage-preview__nums${seg.lines.length > 1 ? ` is-stacked is-${seg.stackedSize}` : ""}`}
          >
            {seg.lines.map((line, i) => (
              <span key={i}>{line}</span>
            ))}
          </span>
        </span>
      ))}
    </span>
  );
}
