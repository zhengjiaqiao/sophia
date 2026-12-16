import { useLayoutEffect, useState, type SVGProps } from "react";
import { t } from "../i18n.ts";
/// 状态点（DESIGN「表格 = 面板 › 指示灯」「视觉优先」，画板 States / Marks）。
///
/// 格回答两件事：**实心＝这个 agent 能用它，圆里挖空的链环＝它在这儿是一条软链接（或副本），不是原件。**
/// 已加上的两种（D-a，#488，2026-10-10 产品负责人定；取代原件 ⦿）都是 12px 实心 `ink`：原件是纯实心圆，
/// 软链接是同一颗实心圆里用遮罩挖空一枚横放的「⊂—⊃」链环（三笔，线宽 1.1；#576 取代 45° 斜放的 lucide `link`），
/// 挖出来的是格子本来的底色、再描回一成点色（`LINK_SHADE`，悬停光晕、勾选行的 surface、深色都成立，不引入新颜色）；
/// 链环只在 skill 格上挖（`link`），
/// MCP 的 ● 与选择行全有时是纯实心。其余记号外径 10px，中心都对准列头中线；「无此格」是 8px 短横，不是状态。
/// 环 1.3 `ink`；未加上的 ○ 调淡调细成 1px `ctl-edge`（#313 R27：满屏的 ○ 退到背景）。
/// 视框仍是 10 方、中心 (5, 5)：12px 的实心多出的 1px 溢出（svg `overflow: visible`），格子与句中的排版不变。
/// 异常画在**同一个 10px 环骨架**上，一个视觉词只学一次，两种异常记号只用格子上的一墨一灰（#455）：
/// 失效＝`ink` 虚线环（4 段、段间 1.5，虚线在空态里已教过「目标不在」）、放不进去＝`ctl-edge` 灰斜杠环 ⊘（同 ○ 的灰，没有或用不了）
/// （无法写入与同名占位同一个记号，裁决 D22：该行已有 `×2`，原因由提示框说）；
/// 整个文件夹是软链接＝环内向右箭头（箭头不穿出环，否则读成 ♂）。
///
/// 只有这一档尺寸（16px 版、反色、自带按钮这三个分支没人用，2026-09-25 删了）。
///
/// 刚写入（DESIGN-components「格子记号 › 刚写入」，#427，取代整格反色闪）：○ 与 ● 是同一套三层——涟漪圆面、细环、实心，
/// 实心常驻、只靠 `scale` 变，所以加上 / 去掉能从一个样子长到另一个样子；挖空的链环跟着实心一起长出来 / 缩回
/// （遮罩挂在被缩放的那一组里面）。播不播由格子上的 `data-flash` 定
/// （首次渲染、滚动、重新渲染不播）：加上时实心从中心长出来、细环淡出、一块浅灰涟漪扩散；去掉时实心缩回、细环淡入，
/// 只在上一个样子确实是 ● 时（`data-from`）——批量里本来就是 ○ 的格不能先冒出一颗 ● 再缩回去。
///
/// 悬停光晕（DESIGN「格子悬停光晕」）：可点的点悬停 / 键盘聚焦时，**点本身一点不变**，
/// 只在点的下层出一圈直径 22 的圆形 hairline 光晕，说「能点」，不预告结果（结果由提示框的动词说）。
/// 原件点了是删原件（先确认），照常出光晕；无此格 / 异常格点了不是开关，不出光晕。
/// 光晕在点的下层，软链接圆里挖空的链环透出的就是它（悬停时链环是 `hairline`，与格子此刻的底一致）。

export type Dot =
  "own" | "linked" | "missing" | "none" | "broken" | "readOnly" | "blocked" | "wholeLinked";

/// 读屏的默认说法：新图形都要有文字，调用方不给就用这一份
/// 各取值是 getter：文案用到时才取，不在模块加载时定死（展开 `...DOT_LABEL` 的调用方是展开那一刻取）
export const DOT_LABEL: Record<Dot, string> = {
  get own() {
    return t("common.dot.own");
  },
  get linked() {
    return t("common.dot.linked");
  },
  get missing() {
    return t("common.dot.missing");
  },
  get none() {
    return t("common.dot.none");
  },
  get broken() {
    return t("common.dot.broken");
  },
  get readOnly() {
    return t("common.dot.readOnly");
  },
  get blocked() {
    return t("common.dot.blocked");
  },
  get wholeLinked() {
    return t("common.dot.wholeLinked");
  },
};

export interface StateDotProps {
  dot: Dot;
  /// 禁用：选择条里「已选的都是原件」那颗禁用键上的原件环，退到 `ctl-edge`
  muted?: boolean;
  /// 读屏名；不给用 DOT_LABEL。悬停说明不在这里：格子的文字由 Tooltip 承载，
  /// 点上不写原生 title（悬停弹系统灰框，2026-10-06）
  label?: string;
  /// 这颗点可点：外层按钮（`StateDotButton`，整格命中与键盘焦点）由调用方放，这里只画记号；
  /// 给 true 时悬停 / 键盘聚焦外层按钮出光晕（只有开 / 关两种与原件出）
  hoverable?: boolean;
  /// 点放在 `surface` 底上（表格的选择行）：光晕换深一档的 `track`——`hairline` 在 surface 上看不见
  onSurface?: boolean;
  /// 点在表格里勾选中的行（`surface` 底）：刚写入的涟漪起始不透明度 .8（face 行 .6），浅灰在 surface 上才看得出
  checkedRow?: boolean;
  /// `linked` 画成软链接：实心圆里挖空链环（skill 格，#488 D-a）。MCP 的 ●（一份独立定义，没有软链接）与
  /// 选择行全有时不给，画纯实心
  link?: boolean;
}

/// 这两种点下去是开关，原件点下去是删原件（DESIGN「删除原件」）：出悬停光晕
const TOGGLES = new Set<Dot>(["linked", "missing", "own"]);

/// 10px 家族：外径 10，环 1.3（r 4.35）`ink`（`.ss-dot__ring`）；箭头 `ink`（currentColor）
const R10 = 4.35;
const W10 = 1.3;
/// 未加上的 ○：环 1px（r 4.5，外径仍是 10），颜色 `ctl-edge` 由 `.ss-dot--missing` 给
const R10_THIN = 4.5;
const W10_THIN = 1;
/// 已加上的实心（原件、软链接、MCP 的 ●）：外径 12（#488 D-a，取代 10），圆心仍在 (5, 5)
const R_FILL = 6;
/// 挖空的链环（#576 画板 2B，取代 #488 斜放的 lucide `link`：两道 S 形曲线在 12px 里太碎）：横放的「⊂—⊃」三笔——
/// 两个半圆括号 + 中间一横，只有直线与半圆；10 方视框里的坐标，居中于圆心，线宽 1.1
export const LINK_GLYPH = [
  "M4.3 3.4H3.4a1.6 1.6 0 0 0 0 3.2H4.3",
  "M5.7 3.4H6.6a1.6 1.6 0 0 1 0 3.2H5.7",
  "M3.9 5H6.1",
] as const;
const LINK_STROKE = 1.1;
/// 链环降对比（#576 产品负责人：「白色的链接稍微灰一点，降低对比度」）：挖空之后用点本身的颜色把链环描回这么多，
/// 挖空处＝格子的底 × (1 − 它) + 点色 × 它——密集成片时不再满屏白线。不用灰色遮罩：遮罩的灰怎么换算亮度
/// 各内核不一（sRGB / linearRGB），描回点色在哪都一样，悬停光晕、勾选行、深色里也跟着底走
const LINK_SHADE = 0.1;

/// 软链接圆的遮罩（白底全留、链环处黑色挖掉；挖得淡一点由 `LINK_SHADE` 描回）：**全文档共用一份**（#488 审查 G：一张几百行的表不再每颗点各带一份），
/// `userSpaceOnUse`，坐标就是每颗点自己 10 方视框里的坐标。遮罩挂在实心圆上、实心圆在被缩放的那一组里，
/// 所以刚写入时链环与圆一起从中心长出来。第一次有软链接点要画时挂到 body 末尾（`ensureLinkMask`），之后一直在
export const LINK_MASK_ID = "ss-dot-link";
export const LINK_MASK_SVG =
  `<svg class="ss-dot-defs" width="0" height="0" aria-hidden="true" focusable="false"><defs>` +
  `<mask id="${LINK_MASK_ID}" maskUnits="userSpaceOnUse" x="-2" y="-2" width="14" height="14">` +
  `<rect x="-2" y="-2" width="14" height="14" fill="white" stroke="none"/>` +
  `<g fill="none" stroke="black" stroke-width="${LINK_STROKE}" stroke-linecap="round" stroke-linejoin="round">` +
  LINK_GLYPH.map((d) => `<path d="${d}"/>`).join("") +
  `</g></mask></defs></svg>`;

/// 文档里还没有那一份遮罩就挂上（画之前、布局阶段调，第一帧就有）；没有 document（服务端渲染、测试）时什么都不做
export function ensureLinkMask() {
  if (typeof document === "undefined" || document.getElementById(LINK_MASK_ID)) return;
  const holder = document.createElement("div");
  holder.innerHTML = LINK_MASK_SVG;
  const svg = holder.firstElementChild;
  if (svg) document.body.appendChild(svg);
}

function Glyph10({ dot, link }: { dot: Dot; link?: boolean }) {
  const ring = (extra?: SVGProps<SVGCircleElement>) => (
    <circle className="ss-dot__ring" cx="5" cy="5" r={R10} strokeWidth={W10} {...extra} />
  );
  switch (dot) {
    // ○ 与 ● 同一套三层，切换时只改样式不换节点（刚写入的动效从一个样子长到另一个样子）：
    // 涟漪圆面（平时透明，压在最下，光晕之上）、○ 的细环（● 时透明）、实心（○ 时缩成 0，外径 12 盖住细环）。
    // 实心包在一组里缩放：软链接的遮罩挂在组里的圆上，链环跟着圆一起缩放
    case "linked":
    case "missing":
      return (
        <>
          <circle className="ss-dot__ripple" cx="5" cy="5" r="5" />
          {ring({ r: R10_THIN, strokeWidth: W10_THIN })}
          <g className="ss-dot__fill">
            <circle
              cx="5"
              cy="5"
              r={R_FILL}
              stroke="none"
              fill="currentColor"
              mask={link ? `url(#${LINK_MASK_ID})` : undefined}
            />
            {link ? (
              // 挖空处描回一层淡的点色（`LINK_SHADE`），链环不再是满亮的白线
              <g strokeWidth={LINK_STROKE} opacity={LINK_SHADE}>
                {LINK_GLYPH.map((d) => (
                  <path key={d} d={d} />
                ))}
              </g>
            ) : null}
          </g>
        </>
      );
    case "own":
      // 纯实心圆，与软链接圆同一个外径（D-a：两者轮廓一样，只差那道挖空的链环）
      return <circle cx="5" cy="5" r={R_FILL} stroke="none" fill="currentColor" />;
    case "none":
      // 8×1.5 短横，颜色由 .ss-dot--none 给（ctl-edge）
      return <path d="M1 5H9" strokeWidth="1.5" />;
    case "broken":
      return ring({
        strokeLinecap: "butt",
        strokeDasharray: "5.33 1.5",
        transform: "rotate(-45 5 5)",
      });
    // 同名占位与无法写入同画 ⊘（D22）：环与斜线同是 ctl-edge 灰（同 ○；#455：用不了不是坏了，也不另给一种灰）——「受阻」靠斜线说，不靠加粗整个记号
    case "readOnly":
    case "blocked":
      return (
        <>
          {ring()}
          <path d="M2 8 L8 2" strokeWidth={W10} />
        </>
      );
    case "wholeLinked":
      return (
        <>
          {ring()}
          <path d="M2.9 5 H7.1 M5.3 3.2 L7.1 5 L5.3 6.8" strokeWidth={W10} />
        </>
      );
  }
}

export function StateDot({
  dot,
  muted,
  label,
  hoverable: canHover,
  onSurface = false,
  checkedRow = false,
  link = false,
}: StateDotProps) {
  const text = label ?? DOT_LABEL[dot];
  // 上一个不同的样子（渲染时就地记，不等副作用）：刚写入的缩回只在从 ● 变来时播
  const [seen, setSeen] = useState<{ dot: Dot; from?: Dot }>({ dot });
  if (seen.dot !== dot) setSeen({ dot, from: seen.dot });
  const from = seen.dot !== dot ? seen.dot : seen.from;
  const classes = ["ss-dot", `ss-dot--${dot}`];
  if (muted) classes.push("is-muted");
  if (onSurface) classes.push("is-on-surface");
  if (checkedRow) classes.push("is-in-checked-row");
  const hoverable = Boolean(canHover) && TOGGLES.has(dot);
  // 挖链环：软链接本身，以及刚从软链接去掉、实心还在缩回的 ○（缩回的是带链环的那颗）；别的 ○ 不挂遮罩
  const linkShown = link && (dot === "linked" || (dot === "missing" && from === "linked"));
  // 全文档那一份遮罩：第一颗软链接点画出来之前挂上
  useLayoutEffect(() => {
    if (linkShown) ensureLinkMask();
  }, [linkShown]);

  return (
    <span className="ss-dot-wrap" role="img" aria-label={text}>
      <svg
        className={classes.join(" ")}
        data-dot={dot}
        data-from={from}
        data-hoverable={hoverable ? "" : undefined}
        width="10"
        height="10"
        viewBox="0 0 10 10"
        fill="none"
        stroke="currentColor"
        strokeWidth={W10}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        {hoverable && (
          // 光晕先画、压在点下层；溢出 viewBox（svg overflow: visible），不占布局
          <circle className="ss-dot__halo" cx="5" cy="5" r="11" stroke="none" />
        )}
        <Glyph10 dot={dot} link={linkShown} />
      </svg>
    </span>
  );
}
