import { useId, useRef, useState } from "react";
import {
  FloatingLayer,
  IconKeyCommitted,
  IconKeyLocal,
  Menu,
  MenuItem,
  RiskNote,
  Tooltip,
} from "./ui/index.ts";
import { t } from "./i18n.ts";
import { commitMenu, type CommitMenu } from "./mcpCommitView.ts";
import type { McpCommitRow } from "./types.ts";

/// 选了另一项：改成随仓库提交（true）/ 不提交；`key` 是打开浮层的那颗键（结果提示锚在它这一行）
type OnPick = (commit: boolean, key: HTMLElement) => void;

/// 钥匙：会随仓库提交＝钥匙 + ↑，不随仓库提交＝只有钥匙（#577）
const keyIcon = (committed: boolean) =>
  committed ? <IconKeyCommitted size={14} /> : <IconKeyLocal size={14} />;

/// 提交状态浮层（#495）：锚在打开它的键上（菜单单选项：图标 + 名字 + 灰字动作 + ✓），二选一，选另一项即改即生效
/// （`onPick`），进撤销。顶上的提示段（`Menu notice`，下接分隔线，#675）一句说 API Key 去哪：会随仓库提交的正文色、
/// 句首红色 `triangle-alert`；不随仓库提交的同一个位置灰字、不带警示（#599）；本地与 .mcp.json 各一份时再一行灰字。
/// 含 API Key 的行两项前画这一对钥匙（兼作名称后那把钥匙的图例），不含的不画图标（#577）
export function CommitLayer({
  menu,
  trigger,
  onClose,
  onPick,
}: {
  menu: CommitMenu;
  trigger: HTMLElement;
  onClose: () => void;
  onPick: OnPick;
}) {
  // 提示段读屏作浮层（role="menu"）的说明：浮层根与提示段用同一个 id（#680）
  const noticeId = useId();
  const notice =
    menu.warn !== null || menu.notes.length > 0 ? (
      <>
        {menu.warn !== null ? <RiskNote block>{menu.warn}</RiskNote> : null}
        {menu.notes.map((note) => (
          <span key={note}>{note}</span>
        ))}
      </>
    ) : undefined;
  return (
    <FloatingLayer
      trigger={trigger}
      onClose={onClose}
      label={t("mcp.commit.menu")}
      describedBy={notice ? noticeId : undefined}
    >
      <Menu notice={notice} noticeId={noticeId} autoFocus>
        {menu.options.map((option) => (
          <MenuItem
            key={String(option.commit)}
            kind="radio"
            checked={option.commit === menu.committed}
            icon={
              menu.key !== null ? (
                <span className="mcp-commit__icon">{keyIcon(option.commit)}</span>
              ) : undefined
            }
            iconTop
            sub={option.sub || undefined}
            disabledReason={option.disabled}
            onSelect={() => {
              onClose();
              if (option.commit !== menu.committed) onPick(option.commit, trigger);
            }}
          >
            {option.commit ? t("mcp.commit.on") : t("mcp.commit.off")}
          </MenuItem>
        ))}
      </Menu>
    </FloatingLayer>
  );
}

/// 钥匙键（#577，DESIGN「MCP › 提交状态」）：git 仓库项目里含像 API Key 的值的行名称后一枚，画 API Key 去哪——会随仓库
/// 提交 / 不随仓库提交（14、`ink-mute`），读屏名 `包含 API Key，会随仓库提交 · 更改`。名称格「不放键」的例外之一
/// （另一个是有更新的 `更新`）。不含 API Key 的行不挂（返回 null），也没有别的入口（#591：不含 API Key 时提不提交无所谓）
export function McpCommitKey({ row, onPick }: { row: McpCommitRow; onPick: OnPick }) {
  const [open, setOpen] = useState(false);
  const keyRef = useRef<HTMLButtonElement>(null);
  const menu = commitMenu(row);
  if (menu.key === null || menu.keyLabel === null) return null;
  return (
    <>
      <Tooltip content={open ? null : menu.keyLabel}>
        <button
          type="button"
          ref={keyRef}
          className="mcp-commitkey"
          aria-label={menu.keyLabel}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {keyIcon(menu.key === "commit")}
        </button>
      </Tooltip>
      {open && keyRef.current ? (
        <CommitLayer
          menu={menu}
          trigger={keyRef.current}
          onClose={() => setOpen(false)}
          onPick={onPick}
        />
      ) : null}
    </>
  );
}
