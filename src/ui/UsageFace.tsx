import type { ReactNode } from "react";
import { t } from "../i18n.ts";
import type { QuotaFace, QuotaLevel } from "../types.ts";

/// 状态小脸（DESIGN-components「状态小脸 UsageFace」；2026-10-09 起，#628 由四档改六档，画板「用量小脸（#628）」方案 D）：
/// 一个额度窗口还剩多少，用一颗有表情的小圆脸说。画哪一档来自 core 的 `face`（按已用，六档），读屏名来自 `level`（四档），
/// 前端都不另算。档内一模一样，跨档时底色、眼睛、嘴一起跳。
/// 状态记号，不是角色：不可点、不回应悬停、不挂提示框（档位词与旁边的读数说的是一件事）。
///
/// 两档尺寸各画一份、对齐自己的像素网格（20：用量页读数卡；16：托盘），不靠缩放同一张图——
/// 1x 屏上五官才不糊成一团，每档至少一个 ≥ 2px 的特征（墨镜镜片、笑眯眼弧、2px 圆点、2px 宽竖眼与汗滴、叉叉）。
/// 扁平：圆形底 `mood-*` + 五官 `mood-ink`（线宽 20 上 1.4、16 上 1.2——再粗叉叉眼会糊成一团；圆头；实心的镜片、圆点、竖眼、
/// 汗滴、小圆嘴），无高光、闪光、腮红、投影、描边。颜色由 ui.css 的 `.ss-face` 给，这里只有形状。

/// 读屏名＝档位词；取值是 getter，文案用到时才取
export const FACE_LABEL: Record<QuotaLevel, string> = {
  get great() {
    return t("usage.face.great");
  },
  get fine() {
    return t("usage.face.fine");
  },
  get tight() {
    return t("usage.face.tight");
  },
  get out() {
    return t("usage.face.out");
  },
};

export type UsageFaceSize = 20 | 16;

export interface UsageFaceProps {
  /// 画哪一档（core 的 `face`）
  face: QuotaFace;
  /// 读屏名用的档位（core 的 `level`）
  level: QuotaLevel;
  /// 20：用量页读数卡（默认）；16：托盘
  size?: UsageFaceSize;
}

/// 一档尺寸的画法：圆的半径与线宽，六档的五官（线 `line`、实心 `solid`）
interface Grid {
  r: number;
  lineWidth: number;
  faces: Record<QuotaFace, ReactNode>;
}

const line = (d: string) => <path className="ss-face__line" d={d} />;

/// 20 网格（中心 10）。嘴是一道二次曲线，每档一个曲率：大笑 → 笑 → 平 → 撇 → 撇得更深
const G20: Grid = {
  r: 9.5,
  lineWidth: 1.4,
  faces: {
    // 墨镜：两片 4×3 圆角镜片 + 顶上一道横梁；大笑
    full: (
      <>
        <g className="ss-face__solid">
          <rect x="5" y="8" width="10" height="1.4" />
          <rect x="5" y="8" width="4" height="3" rx="1.2" />
          <rect x="11" y="8" width="4" height="3" rx="1.2" />
        </g>
        {line("M7.15 12.6Q10 15.45 12.85 12.6")}
      </>
    ),
    // 笑眯眼：两道上弯弧；笑
    plenty: (
      <>
        {line("M6.4 9.4q1.2-1.7 2.4 0M11.2 9.4q1.2-1.7 2.4 0")}
        {line("M7.3 12.95Q10 14.35 12.7 12.95")}
      </>
    ),
    // 圆点眼（2px 实心点）；平嘴
    half: (
      <>
        <g className="ss-face__solid">
          <circle cx="7.5" cy="9" r="1.05" />
          <circle cx="12.5" cy="9" r="1.05" />
        </g>
        {line("M7.4 13.3h5.2")}
      </>
    ),
    // 竖眼（2px 宽的竖胶囊，落在整像素上）；撇嘴
    low: (
      <>
        <g className="ss-face__solid">
          <rect x="6" y="7" width="2" height="4" rx="1" />
          <rect x="12" y="7" width="2" height="4" rx="1" />
        </g>
        {line("M7.4 13.6Q10 12.4 12.6 13.6")}
      </>
    ),
    // 竖眼 + 右上一滴汗（实心）；撇得更深
    last: (
      <>
        <g className="ss-face__solid">
          <rect x="6" y="7" width="2" height="4" rx="1" />
          <rect x="12" y="7" width="2" height="4" rx="1" />
          <path d="M15.9 3.6q1.6 2.1 0 3.4q-1.6-1.3 0-3.4z" />
        </g>
        {line("M7.4 13.8Q10 11.75 12.6 13.8")}
      </>
    ),
    // 叉叉眼 + 小圆嘴
    out: (
      <>
        {line("M6.2 8l2.2 2.2M8.4 8l-2.2 2.2M11.6 8l2.2 2.2M13.8 8l-2.2 2.2")}
        <ellipse className="ss-face__solid" cx="10" cy="13.4" rx="1.3" ry="1.1" />
      </>
    ),
  },
};

/// 16 网格（中心 8）
const G16: Grid = {
  r: 7.6,
  lineWidth: 1.2,
  faces: {
    full: (
      <>
        <g className="ss-face__solid">
          <rect x="4" y="6" width="8" height="1.2" />
          <rect x="4" y="6" width="3.2" height="2.4" rx="1" />
          <rect x="8.8" y="6" width="3.2" height="2.4" rx="1" />
        </g>
        {line("M5.65 10Q8 12.35 10.35 10")}
      </>
    ),
    plenty: (
      <>
        {line("M5 7.5q1.05-1.5 2.1 0M8.9 7.5q1.05-1.5 2.1 0")}
        {line("M5.8 10.3Q8 11.45 10.2 10.3")}
      </>
    ),
    half: (
      <>
        <g className="ss-face__solid">
          <circle cx="6" cy="7.2" r="1" />
          <circle cx="10" cy="7.2" r="1" />
        </g>
        {line("M5.9 10.6h4.2")}
      </>
    ),
    low: (
      <>
        <g className="ss-face__solid">
          <rect x="5" y="5.4" width="2" height="3.4" rx="1" />
          <rect x="9" y="5.4" width="2" height="3.4" rx="1" />
        </g>
        {line("M5.9 10.85Q8 9.9 10.1 10.85")}
      </>
    ),
    last: (
      <>
        <g className="ss-face__solid">
          <rect x="5" y="5.4" width="2" height="3.4" rx="1" />
          <rect x="9" y="5.4" width="2" height="3.4" rx="1" />
          <path d="M12.9 2.6q1.4 1.8 0 2.9q-1.4-1.1 0-2.9z" />
        </g>
        {line("M5.9 11Q8 9.35 10.1 11")}
      </>
    ),
    out: (
      <>
        {line("M4.9 6.3l1.8 1.8M6.7 6.3l-1.8 1.8M9.3 6.3l1.8 1.8M11.1 6.3l-1.8 1.8")}
        <ellipse className="ss-face__solid" cx="8" cy="10.7" rx="1.1" ry="0.9" />
      </>
    ),
  },
};

export function UsageFace({ face, level, size = 20 }: UsageFaceProps) {
  const grid = size === 16 ? G16 : G20;
  const c = size / 2;
  return (
    <svg
      className={`ss-face ss-face--${face}`}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      strokeWidth={grid.lineWidth}
      role="img"
      aria-label={FACE_LABEL[level]}
    >
      <circle className="ss-face__bg" cx={c} cy={c} r={grid.r} />
      {grid.faces[face]}
    </svg>
  );
}
