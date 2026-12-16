import { useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Tooltip } from "./Tooltip.tsx";

/// 页签滑槽（DESIGN「页签 Tabs」「控件有重量」，物性之二）。
///
/// 一条凹下去的槽（`surface` 底、`recess-tabs` 内凹、`tab-track` 10 圆角、内边距 3），
/// 选中的那一页是槽里一枚抬起的纸面滑块（`paper` + `raise`，`control` 7 圆角）——**位置＝当前页**。
/// 页签高 28、左右 16、`nav` 档 Barlow，选中 `ink`；标签一律原样、不大写、字距 0（`我的 ｜ 发现`、
/// `Skills` `MCP`，DESIGN「一律原样，不大写」）。页签之间没有竖线、没有下划线。
///
/// **按下即切**（⑰；切页签天然可逆，不需要「移开取消」）：主键按下的那一刻就切，滑块由阻尼弹簧
/// 带过去（260ms `--spring-slide`，停稳不弹）；按住期间滑块贴近槽底，松开弹簧回位。键盘（空格、回车）
/// 与读屏照旧走 click。滑块不能拖：两个选项，点就够（⑩）。reduced-motion 下即时到位。
/// 滑块的位置量自选中页签的盒子；量到之前（首帧、静态渲染）由选中的页签自己画滑块，所以没有闪烁。
///
/// **只有图标的页签**（`iconOnly`，2026-10-09 #397：设置「外观」的 显示器 / 太阳 / 月亮）：每项只画 `icon`，
/// `label` 改作读屏名（`aria-label`）与悬停提示框（组件库 `Tooltip`，不用原生 title；有 `tip` 时提示框写 `tip`）。
/// 只给别的软件里见过、一眼认得的图形；Tab 照常可达。
///
/// 用在哪：位置页的页面头、设置行与推入页里的分段选择。**不用在**页内筛选（那是筛选片）、网关切换（网关是列表行）。
/// 语义是导航：`<nav>` 里的按钮，当前页 `aria-current="page"`。

export interface TabItem<T extends string> {
  id: T;
  /// 原样显示（`Skills`、`本周 · Fable`）；`iconOnly` 时不显示，作读屏名与提示框
  label: string;
  /// 16px 图形（icons.tsx）。只在 `iconOnly` 时画
  icon?: ReactNode;
  /// 字后的计数（12 tabular，同来源胶囊的计数；选模型浮层的 `已选 5`）：变了弹一下。不给就没有
  count?: number;
  /// 这一页签的说明（提示框，悬停 / 键盘聚焦停一会儿出）：用量推入页「刷新」的「自动」「打开时」。不给就没有
  tip?: string;
}

export interface TabsProps<T extends string> {
  items: ReadonlyArray<TabItem<T>>;
  value: T;
  onChange: (id: T) => void;
  /// 读屏名：这一组导航管什么（`功能`）
  label: string;
  /// 紧凑档：页签高 24、13 号字（设置行里的分段选择，如用量页的「数字」「刷新」；完整榜单页头右端的「近一周热门 | 总榜」）
  compact?: boolean;
  /// 只有图标：每项画 `icon`，`label` 作读屏名与提示框（设置「外观」）。每一项都要给 `icon`
  iconOnly?: boolean;
}

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  label,
  compact = false,
  iconOnly = false,
}: TabsProps<T>) {
  const trackRef = useRef<HTMLElement>(null);
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);

  // 量选中页签在槽里的位置：选中变了、槽的大小变了（字体晚到、窗口缩放）都重量
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const measure = () => {
      const on = track.querySelector<HTMLElement>(".ss-tabs__tab.is-on");
      if (!on) {
        setThumb(null);
        return;
      }
      // 滑块的 left 从槽的内边距盒左沿起算（槽 position: relative）。按两者的位置相减，不用 offsetLeft：
      // 带说明的页签外面有一层提示框包层（position: relative），offsetLeft 会从包层算起
      // 位置与宽都取视觉坐标，再按槽的缩放折回布局坐标（推入页滑入时可能带缩放）
      const box = track.getBoundingClientRect();
      const r = on.getBoundingClientRect();
      const scale = box.width > 0 ? track.offsetWidth / box.width : 1;
      setThumb({ x: (r.left - box.left) * scale - track.clientLeft, w: r.width * scale });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, [value, items]);

  const style = thumb
    ? ({ "--thumb-x": `${thumb.x}px`, "--thumb-w": `${thumb.w}px` } as CSSProperties)
    : undefined;

  return (
    <nav
      ref={trackRef}
      className={`ss-tabs${compact ? " ss-tabs--compact" : ""}${thumb ? " has-thumb" : ""}`}
      aria-label={label}
      style={style}
    >
      <span className="ss-tabs__thumb" aria-hidden="true" />
      {items.map((item) => {
        const on = item.id === value;
        const tab = (
          <button
            key={item.id}
            type="button"
            className={`ss-tabs__tab${on ? " is-on" : ""}`}
            aria-current={on ? "page" : undefined}
            aria-label={iconOnly ? item.label : undefined}
            // 指针主键按下即切；click 只接键盘与读屏（detail 为 0），指针那一下在按下时已经切过
            onPointerDown={(e) => {
              if (e.button === 0 && !on) onChange(item.id);
            }}
            onClick={(e) => {
              if (e.detail === 0 && !on) onChange(item.id);
            }}
          >
            {iconOnly ? item.icon : item.label}
            {item.count !== undefined ? (
              // key 随数字变：换一个数就重新挂上，弹一下（DESIGN-components「页签」计数）
              <span key={item.count} className="ss-tabs__count">
                {item.count}
              </span>
            ) : null}
          </button>
        );
        // 只有图标的：名字一律经提示框说出来（没有 tip 时就是 label）
        const tip = item.tip ?? (iconOnly ? item.label : undefined);
        return tip ? (
          <Tooltip key={item.id} content={tip}>
            {tab}
          </Tooltip>
        ) : (
          tab
        );
      })}
    </nav>
  );
}
