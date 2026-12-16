import type { KeyboardEvent, MouseEvent, ReactNode, Ref } from "react";
import { Drawer, DrawerHandle } from "./Drawer.tsx";
import { IconTick } from "./icons.tsx";
import { Tooltip } from "./Tooltip.tsx";

/// 列表行（DESIGN「网关」「添加来源」：两者同一骨架，⑤）：**两行、整行可点**的列表项，下挂一格抽屉。
///
/// ```
/// [勾选 24] [拉手 18 · 6] 名字（15 ink，放不下截断）              [行尾动作列]
///                              第二行（12 ink-mute，上距 3）
///   ↳ 抽屉：左沿对齐名字
/// ```
/// - 行首勾选格可选（`check`，通常是 `Checkbox`）：有它时拉手平时不画，悬停这一行 / 键盘焦点在行里 / 已拉开才出；
///   没有时拉手常显（DESIGN「抽屉」：只有出现时机随行不同，形与方向处处一样）
/// - 拉手自成一列，各行名字对齐；没有抽屉的行这一格留空。整张列表都没有抽屉时给 `drawerColumn={false}`：
///   不留这一列，名字落在列表的左线上（模型提供商页，走查 2026-10-07）
/// - **点整行＝拉开 / 收起抽屉**（勾选格与行尾动作列里的点击不算，它们各有各的事）；Esc 收起
/// - 悬停：整行 `surface` 带（`control` 7，左右各外扩 8，文字起点不变；裁决：整行能点就有悬停回应）；
///   拉开着不出悬停带；右键菜单开着时给 `highlighted` 保持亮着
/// - 行与行之间 1px `row-line`（画在「行 + 抽屉」这一组的底下，抽屉属于它上面那一行；最后一行不画）
/// - **放进会裁 overflow 的滚动区时**：悬停带左右各外扩 8，会被滚动区裁掉。滚动区（连同它的渐隐层）向两侧各让出 8——
///   外层（`FadeViewport`）`margin-inline: -8px`、里面的滚动区 `padding-inline: 8px`（添加来源页的候选列表就这样放）；
///   行本身不改，文字起点不变
///
/// - **钉顶档**（`pinned`，2026-10-09 合集介绍页成员列表最上面的三态全选）：`position: sticky` 钉在滚动区顶上，`face` 底盖住从下面滚上来的行
/// - **已完成档**（`done`，勾选格的位置换成绿色对勾，DESIGN-components「勾选框 › 已经装好的项」）：给一句悬停说明（`已安装`），
///   勾选格换成 `ok` 绿的 `IconTick`，名字退到 `ink-mute`；排到列表最后由调用方负责。不用禁用的勾选框（斜线读成「装不了」）
///
/// - **整行推入档**（`onOpen`，2026-10-10 #479 合集介绍页的成员行：点名字和说明推入这个 skill 的介绍页）：读屏结构同发现页的榜单行——
///   一颗透明、盖满整行（连同外扩 8 的行带）的整行键（读屏名 `openLabel`）与勾选格、行尾动作列做兄弟元素，不把键套在行里；
///   名字、说明浮在整行键上面（说明的悬停提示照常），点它们同点整行，勾选格与行尾动作列里的点击不算；
///   悬停或键盘焦点到整行键时出行带；上下键在同一组（`role="group"` 或 `data-rank-scope`）的各行整行键之间移动。与抽屉互斥
///
/// 行的内容全由插槽给：名字、第二行、行尾动作、抽屉内容。表格行不是它（列由表格定、格子是动作）

export interface ListRowProps {
  /// 名字：body 15 `ink`，放不下截断
  title: ReactNode;
  /// 第二行：12 `ink-mute`（`地址 · 已连接 · 已选 2 / 103`），怎么截断由内容自己定
  sub?: ReactNode;
  /// 行首勾选格（24 宽）：通常是 `Checkbox`。给了拉手就平时隐藏
  check?: ReactNode;
  /// 已完成：勾选格的位置画绿色对勾、悬停出这句话（`已安装`），名字退到 `ink-mute`。优先于 `check`
  done?: string;
  /// 钉在滚动区顶上（`face` 底）
  pinned?: boolean;
  /// 行尾动作列（键间 4）：`再试一次`、铅笔、垃圾桶
  actions?: ReactNode;
  /// 抽屉内容。给了才有拉手、整行才可点
  drawer?: ReactNode;
  /// 留不留拉手列（默认留）：整张列表都没有抽屉时给 false，名字落在列表左线上
  drawerColumn?: boolean;
  /// 抽屉拉开没有（调用方的状态）
  open?: boolean;
  /// 点名字和说明＝推入（整行推入档；勾选格与行尾动作列不算）。给了就不要给 `drawer`
  onOpen?: () => void;
  /// 点行（勾选控件与行尾动作列以外）＝调用方的事，不推入、不出整行键：合集页成员行点整行＝勾选
  /// （勾选控件自己管键盘与读屏，行只是放大的点击区，同 `<label>`）。给了就不要给 `onOpen` / `drawer`
  onRowClick?: () => void;
  /// 整行键的读屏名（`onOpen` 时用；只念名字，调用方必须给）
  openLabel?: string;
  /// 整行键的补充说明（读屏需要时再念）：第二行那一块的 id
  openDescribedBy?: string;
  /// 这一行是列表里的一项（`role="listitem"`，外层是 `role="list"`）：整行推入档的入口靠它找回，返回时焦点还给这一行
  listItem?: boolean;
  /// 点整行、点拉手、Esc：切换抽屉
  onToggle?: () => void;
  /// 拉手的读屏名：说拉开的是什么（`openrouter 的模型`）
  drawerLabel?: string;
  /// 抽屉的 id（拉手的 aria-controls）
  drawerId?: string;
  /// 行与抽屉之间的一块（这一行没写成时的灰面板）
  notice?: ReactNode;
  /// 右键菜单开着：保持行带亮着
  highlighted?: boolean;
  /// 右键菜单（`contextMenuHandler(...)`）
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
  /// 刚加进来：行带 `surface` 闪一下（`--dur-flash`，同来源行）。调用方过了这段时长撤掉（`motionMs("--dur-flash")`）
  flash?: boolean;
  /// 挂在这一组的外层上（行的转场：刚加入时闪两下）
  className?: string;
  /// 这一组外层的动画播完（调用方据此撤掉闪烁类）
  onAnimationEnd?: () => void;
  /// 行本身（可点的那一块）的 ref：浮起提示锚在它上面
  rowRef?: Ref<HTMLDivElement>;
}

/// 上下键在整行键之间移动；回车 / 空格是整行键自己的点击
function openKeys(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const scope = event.currentTarget.closest('[data-rank-scope], [role="group"], [role="list"]');
  const rows = Array.from(scope?.querySelectorAll<HTMLElement>(".ss-listrow__open") ?? []);
  const next = rows[rows.indexOf(event.currentTarget) + (event.key === "ArrowDown" ? 1 : -1)];
  if (next) {
    event.preventDefault();
    next.focus();
  }
}

export function ListRow({
  title,
  sub,
  check: checkSlot,
  done,
  pinned = false,
  actions,
  drawer,
  drawerColumn = true,
  open = false,
  onOpen,
  onRowClick,
  openLabel,
  openDescribedBy,
  listItem = false,
  onToggle,
  drawerLabel,
  drawerId,
  notice,
  highlighted = false,
  flash = false,
  onContextMenu,
  className,
  onAnimationEnd,
  rowRef,
}: ListRowProps) {
  const check =
    done !== undefined ? (
      <Tooltip content={done} focusable>
        <span className="ss-listrow__done" role="img" aria-label={done}>
          <IconTick />
        </span>
      </Tooltip>
    ) : (
      checkSlot
    );
  const hasDrawer = drawer !== undefined && drawer !== null;
  const hasCheck = check !== undefined && check !== null;
  const checkClass =
    done !== undefined || !onOpen ? "ss-listrow__check" : "ss-listrow__check is-control";
  const classes = ["ss-listrow"];
  if (hasCheck) classes.push("has-check");
  if (open) classes.push("is-open");
  if (highlighted) classes.push("is-highlighted");
  if (flash) classes.push("is-flash");
  if (pinned) classes.push("is-pinned");
  if (done !== undefined) classes.push("is-done");
  if (className) classes.push(className);

  // 点整行拉开 / 收起；勾选格与行尾动作列里的点击各有各的事
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as Element;
    if (target.closest(".ss-listrow__check, .ss-listrow__actions")) return;
    onToggle?.();
  };
  const onOpenClick = (e: MouseEvent<HTMLDivElement>) => {
    // 勾选格这一整列（整行高、连同外扩的 8）只管勾选；已装行的格子里是对勾、不是控件，照样推入
    const target = e.target as Element;
    if (target.closest(".ss-listrow__actions, .ss-listrow__check.is-control")) return;
    onOpen?.();
  };
  const onRowClickAt = (e: MouseEvent<HTMLDivElement>) => {
    // 勾选控件自己切；行尾动作列各有各的事
    const target = e.target as Element;
    if (target.closest('.ss-listrow__actions, [role="checkbox"], button, a[href]')) return;
    onRowClick?.();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && open && onToggle) {
      e.stopPropagation();
      onToggle();
    }
  };

  return (
    <div
      className={classes.join(" ")}
      role={listItem ? "listitem" : undefined}
      onKeyDown={hasDrawer ? onKeyDown : undefined}
      onAnimationEnd={
        onAnimationEnd
          ? (e) => {
              if (e.target === e.currentTarget) onAnimationEnd();
            }
          : undefined
      }
    >
      <div
        ref={rowRef}
        className="ss-listrow__main"
        data-drawer-row={hasDrawer ? "" : undefined}
        data-open-row={onOpen ? "" : undefined}
        data-click-row={onRowClick ? "" : undefined}
        onClick={hasDrawer ? onClick : onOpen ? onOpenClick : onRowClick ? onRowClickAt : undefined}
        onContextMenu={onContextMenu}
      >
        {onOpen ? (
          <button
            type="button"
            className="ss-listrow__open"
            data-row-open=""
            aria-label={openLabel}
            aria-describedby={openDescribedBy}
            onKeyDown={openKeys}
          />
        ) : null}
        {hasCheck ? <span className={checkClass}>{check}</span> : null}
        {drawerColumn || hasDrawer ? (
          <span className="ss-listrow__handle">
            {hasDrawer && onToggle ? (
              <DrawerHandle
                open={open}
                onToggle={onToggle}
                label={drawerLabel ?? ""}
                controls={drawerId}
                always={!hasCheck}
              />
            ) : null}
          </span>
        ) : null}
        <span className="ss-listrow__content">
          <span className="ss-listrow__title">{title}</span>
          {sub !== undefined && sub !== null ? (
            <span className="ss-listrow__sub">{sub}</span>
          ) : null}
        </span>
        {actions ? <span className="ss-listrow__actions">{actions}</span> : null}
      </div>
      {notice ? <div className="ss-listrow__notice">{notice}</div> : null}
      {hasDrawer ? (
        // 抽屉左沿对齐名字：勾选格 24、拉手 18 + 6
        <Drawer open={open} id={drawerId} inset={hasCheck ? 48 : 24} rule={false} flush>
          {drawer}
        </Drawer>
      ) : null}
    </div>
  );
}
