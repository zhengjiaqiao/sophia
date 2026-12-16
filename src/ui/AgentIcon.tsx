import type { ReactNode } from "react";
import { AGENT_MARK_KEYS, BRAND_MARK_PREFIX, BRAND_MARKS, brandMarkId } from "./brandMarks.ts";
import type { BrandMark } from "./brandMarks.ts";
import { ColumnBadgeIcon, type ColumnBadge } from "./icons.tsx";
import { Tooltip } from "./Tooltip.tsx";

/// agent 图标（DESIGN「agent 图标」，画板 Marks「agent 图标」）。旁边的名字由调用方写（原来的 `AgentMark`
/// 图标 + 名字组合没人用，2026-09-25 删了；矩阵列头由表格自己排）。
///
/// 一律单色 inline SVG，`currentColor` 取色：常态主文字色，未启用 / 禁用退到弱文字色。
/// **不用品牌色**。实现时用各项目官方 SVG 转单色，不手画；**所有出现处走这一个定义**。
///
/// - Claude Code、Claude Desktop：放射星形（同一个 Claude 标志）。光学补偿——放射实线比同尺寸线性图标重，描边降到 1.2、视觉小 1px
/// - Codex：OpenAI 绳结（simple-icons 官方 path，单色填充）。识别特征是中心六边形空洞 +
///   六段逐段旋转 60° 的交织；第一版六瓣软轮廓在 16px 下读成云 / 齿轮，已换。光学补偿（2026-09-30 产品负责人真机：
///   「codex 的比 claude 大很多」）：官方 path 铺满 24 的画框、又是实心，16 格里约 15、比细线星形（约 12.5）大一圈重一截——
///   画框四周各留 1.5（27 见方），绳结落到约 13
/// - Cursor：立方体线稿；Gemini CLI：实心四角星
/// - 模型提供商（`provider:<品牌>`，#347）：lobe-icons / simple-icons 的单色官方 path，数据与光学补偿在 `brandMarks.ts`，
///   哪一家用哪一枚由 `providerBrand.ts` 认；OpenAI 用上面 Codex 的绳结
/// - 其余 agent（#468）：同样在 `brandMarks.ts`——lobe-icons、竞品仓库里的官方标志，WorkBuddy 由它 App 图标描成的剪影；
///   哪个 agent 用哪一枚由 `AGENT_MARK_KEYS` 认（同一品牌的产品共用一枚）
///
/// 其余降级成**首字母方块**（14px、4 圆角、1px `ctl-border` 边、Barlow 11/600 大写首字母）。它是图标缺席时的占位，
/// 可以单独出现（矩阵列头只画图标，#468），全名在提示框与读屏名里；一张表里首字母撞了时由调用方给两个字母（`initial`）。

const OPENAI_KNOT =
  "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z";

type Drawn = {
  kind: "stroke" | "fill";
  viewBox: string;
  body: ReactNode;
  star?: boolean;
  /// 填充规则：lobe-icons 的标志是 evenodd；不写是默认的 nonzero
  rule?: "evenodd";
};

/// Claude 的标志：Claude Code 与只有 MCP 的 Claude Desktop 共用（DESIGN「MCP 支持哪些 agent」）
const CLAUDE_MARK: Drawn = {
  kind: "stroke",
  viewBox: "0 0 16 16",
  star: true,
  body: <path d="M8 1.3v13.4M4.3 13.1L11.7 2.9M2.5 9.8l11-3.6M2.5 6.2l11 3.6M4.3 2.9l7.4 10.2" />,
};

/// OpenAI 绳结：Codex 与提供商 OpenAI 共用
const OPENAI_MARK: Drawn = {
  kind: "fill",
  viewBox: "-1.5 -1.5 27 27",
  body: <path d={OPENAI_KNOT} />,
};

const ICONS: Record<string, Drawn> = {
  "claude-code": CLAUDE_MARK,
  "claude-desktop": CLAUDE_MARK,
  codex: OPENAI_MARK,
  cursor: {
    kind: "stroke",
    viewBox: "0 0 16 16",
    body: (
      <>
        <path d="M8 1.6l5.5 3.2v6.4L8 14.4 2.5 11.2V4.8Z" />
        <path d="M8 8v6.4M8 8l5.5-3.2M8 8L2.5 4.8" />
      </>
    ),
  },
  "gemini-cli": {
    kind: "fill",
    viewBox: "0 0 16 16",
    body: (
      <path d="M8 1.1C8.5 5.1 10.9 7.5 14.9 8C10.9 8.5 8.5 10.9 8 14.9C7.5 10.9 5.1 8.5 1.1 8C5.1 7.5 7.5 5.1 8 1.1Z" />
    ),
  },
};

/// 提供商标志（`provider:<品牌>`）：官方 path 原样，画框已做光学补偿（`brandMarks.ts`）
function fromMark(mark: BrandMark): Drawn {
  return {
    kind: "fill",
    viewBox: mark.viewBox,
    rule: mark.rule === "nonzero" ? undefined : "evenodd",
    body: mark.paths.map((p, i) =>
      typeof p === "string" ? (
        <path key={i} d={p} />
      ) : (
        <path key={i} d={p.d} fillOpacity={p.opacity} />
      ),
    ),
  };
}

const PROVIDER_ICONS: Record<string, Drawn> = Object.fromEntries([
  ...Object.entries(BRAND_MARKS).map(([brand, mark]) => [brandMarkId(brand), fromMark(mark)]),
  [brandMarkId("openai"), OPENAI_MARK],
]);

function drawnOf(id: string): Drawn | undefined {
  if (Object.prototype.hasOwnProperty.call(ICONS, id)) return ICONS[id];
  if (Object.prototype.hasOwnProperty.call(PROVIDER_ICONS, id)) return PROVIDER_ICONS[id];
  // agent 用它家的官方标志（数据在 brandMarks.ts，按 agent id 认是哪一枚）
  const key = Object.prototype.hasOwnProperty.call(AGENT_MARK_KEYS, id)
    ? AGENT_MARK_KEYS[id]
    : undefined;
  if (key !== undefined) return PROVIDER_ICONS[brandMarkId(key)];
  // 列 id `<agent>:<哪一处>`（`claude-code:local`）用那个 agent 的
  const at = id.indexOf(":");
  return at > 0 && !id.startsWith(BRAND_MARK_PREFIX) ? drawnOf(id.slice(0, at)) : undefined;
}

/// 这个 agent（或 `provider:<品牌>`）有没有画得出的图标
export function hasAgentIcon(id: string): boolean {
  return drawnOf(id) !== undefined;
}

/// 名字的首字母，取不到就用问号占位
export function agentInitial(name: string): string {
  const first = name.trim().charAt(0);
  return first ? first.toUpperCase() : "?";
}

export interface AgentIconProps {
  id: string;
  /// 降级成首字母方块时要用它的首字母；读屏名也是它
  name: string;
  /// 格子尺寸（默认 16；图标键 14、模型页 24）。Claude 星形在格子里小 1px 居中
  size?: number;
  /// 旁边**没有**名字时给 true：图标自己带 `aria-label`，悬停出名字的提示框（提示条里的图标组）。
  /// 不写原生 title、也不在 svg 里放 `<title>`：两者悬停都弹系统灰框（2026-10-06）
  labelled?: boolean;
  /// 首字母方块里写什么（默认名字首字母）。一张表里同字母撞了时由调用方给两个字母（`Cl` `Co`），方块随字变宽
  initial?: string;
  /// 右下角外侧的角标（#500）：只画图标的一组里同一品牌出现了几个产品时，区分是哪个产品（Code 终端、Desktop 显示器、
  /// Trae 国际版 地球；挂哪枚、挂不挂由调用方按 `iconGroupBadges` 定）。同列头角标一档（`ColumnBadgeIcon`），
  /// 往右多占角标的宽、不压标志；读屏名照旧是全名
  badge?: ColumnBadge;
}

/// 只有图标本身。旁边有名字时读屏跳过它（名字已说）；没有名字时给 `labelled`
export function AgentIcon(props: AgentIconProps) {
  const glyph = <AgentGlyph {...props} />;
  const icon = props.badge ? (
    <span className="ss-mark__badged">
      {glyph}
      <ColumnBadgeIcon kind={props.badge} className="ss-mark__badge" />
    </span>
  ) : (
    glyph
  );
  return props.labelled ? <Tooltip content={props.name}>{icon}</Tooltip> : icon;
}

function AgentGlyph({ id, name, size = 16, labelled, initial }: AgentIconProps) {
  const a11y = labelled
    ? { role: "img" as const, "aria-label": name }
    : { "aria-hidden": true as const };
  const drawn = drawnOf(id);

  if (!drawn) {
    // 降级：14px 首字母方块（专名首字母取大写），放在 size 见方的格子里居中，
    // 和画得出标志的那几行名字起点对齐（2026-10-09 #347：预设名单里上下挨着时差 2px）
    return (
      <span className="ss-mark__glyph" style={{ width: size, height: size }}>
        <span
          className={`ss-mark__box${initial && initial.length > 1 ? " ss-mark__box--two" : ""}`}
          {...a11y}
        >
          {initial ?? agentInitial(name)}
        </span>
      </span>
    );
  }

  // 星形光学补偿：画在小 1px 的 svg 里，外层格子仍是 size，居中
  const drawSize = drawn.star ? size - 1 : size;
  const svg = (
    <svg
      width={drawSize}
      height={drawSize}
      viewBox={drawn.viewBox}
      fill={drawn.kind === "fill" ? "currentColor" : "none"}
      fillRule={drawn.rule}
      stroke={drawn.kind === "stroke" ? "currentColor" : undefined}
      strokeWidth={drawn.kind === "stroke" ? (drawn.star ? 1.2 : 1.4) * (16 / size) : undefined}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      {...(labelled ? {} : { "aria-hidden": true as const })}
    >
      {drawn.body}
    </svg>
  );
  return (
    <span
      className="ss-mark__glyph"
      style={{ width: size, height: size }}
      {...(labelled ? { role: "img" as const, "aria-label": name } : {})}
    >
      {svg}
    </span>
  );
}
