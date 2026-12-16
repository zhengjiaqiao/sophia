import {
  DOT_LABEL,
  FACE_LABEL,
  Indicator,
  StateDot,
  StateDotButton,
  Tag,
  UsageFace,
} from "../index.ts";
import type { Dot } from "../index.ts";
import type { QuotaFace, QuotaLevel } from "../../types.ts";
import { Block, Family, Specimen } from "./Gallery.tsx";

const DOTS: Dot[] = ["linked", "missing", "own", "none", "broken", "blocked", "wholeLinked"];
/// 六档按已用（core `usage::format::quota_face`，#628）：画哪一档、读屏名用的档位（`quota_level`）、已用、示例读数、条长
const FACES: [QuotaFace, QuotaLevel, string, string, number][] = [
  ["full", "great", "< 20%", "剩 92%", 92],
  ["plenty", "great", "20%–< 50%", "剩 63%", 63],
  ["half", "fine", "50%–< 70%", "剩 41%", 41],
  ["low", "tight", "70%–< 90%", "剩 22%", 22],
  ["last", "tight", "90%–< 100%", "剩 6%", 6],
  ["out", "out", "100%", "已用尽", 0],
];

/// 状态记号：格子记号、标识、指示点、状态小脸
export function MarksFamily() {
  return (
    <Family
      id="marks"
      title="状态记号"
      lead="格子记号说「这个 agent 能不能用它」；标识是名字后不可点的纯文字；指示点只说「开着」，只在看不到开关的地方。"
    >
      <Block
        name="StateDot"
        guide="格子里能不能用、原件 / 软链接（纯实心是原件、挖空链环是软链接；○ ⊘）｜ 开没开用指示点"
      >
        {DOTS.map((dot) => (
          <Specimen key={dot} label={`${dot} · ${DOT_LABEL[dot]}`}>
            <StateDot dot={dot} />
          </Specimen>
        ))}
        <Specimen label="linked + link · skill 的软链接（圆里挖空链环）">
          <StateDot dot="linked" link />
        </Specimen>
        <Specimen label="软链接 · 悬停（链环透出光晕）" force="hover">
          <StateDotButton aria-label="brainstorming · Codex：已加上 · 软链接">
            <StateDot dot="linked" link hoverable />
          </StateDotButton>
        </Specimen>
        <Specimen label="可点（StateDotButton）· 悬停出光晕" force="hover">
          <StateDotButton aria-label="brainstorming · Codex：未加上">
            <StateDot dot="missing" hoverable />
          </StateDotButton>
        </Specimen>
        <Specimen label="可点 · 键盘焦点" force="focus">
          <StateDotButton aria-label="brainstorming · Codex：已加上">
            <StateDot dot="linked" hoverable />
          </StateDotButton>
        </Specimen>
        <Specimen label="surface 底上（选择行）· 光晕换 track" force="hover">
          <span className="gallery-surface">
            <StateDotButton aria-label="选中的都加到 Codex">
              <StateDot dot="missing" hoverable onSurface />
            </StateDotButton>
          </span>
        </Specimen>
        <Specimen label="禁用（已选的都是原件）">
          <StateDot dot="own" muted />
        </Specimen>
      </Block>

      <Block name="Tag" guide="名字后的不可点纯文字标识（同名、Codex 不支持、×2）｜ 能点的动作用键">
        <Specimen label="strong">
          <Tag>同名</Tag>
        </Specimen>
        <Specimen label="weak · 带提示框">
          <Tag tone="weak" tip="notion 在 Claude Code 与 Codex 里的配置不一样">
            2 份不一样
          </Tag>
        </Specimen>
        <Specimen label="weak">
          <Tag tone="weak">Codex 不支持</Tag>
        </Specimen>
        <Specimen label="count ×2（同名）">
          <span className="gallery-row">
            defuddle{" "}
            <Tag tone="count" label="同名：有 2 份">
              ×2
            </Tag>
          </span>
        </Specimen>
      </Block>

      <Block
        name="UsageFace"
        guide="一个额度窗口还剩多少（六档按已用，档位来自 core；读屏名按四档）：用量页 20、托盘 16，用量条末尾、百分比前 ｜ 余额行、菜单栏、空态、当角色用"
      >
        {FACES.map(([face, level, used]) => (
          <Specimen key={face} label={`${face} · ${FACE_LABEL[level]} · 已用 ${used} · 20 / 16`}>
            <span className="gallery-row">
              <UsageFace face={face} level={level} />
              <UsageFace face={face} level={level} size={16} />
            </span>
          </Specimen>
        ))}
        <Specimen
          label="灰色细条 + 8 + 小脸 + 6 + 百分比（一张卡里小脸与百分比上下对齐）"
          width={280}
        >
          <span className="gallery-faces">
            {FACES.map(([face, level, , pct, bar]) => (
              <span key={face} className="gallery-faces__row">
                <span className="gallery-faces__bar">
                  <i style={{ width: `${bar}%` }} />
                </span>
                <UsageFace face={face} level={level} />
                <span className="gallery-faces__pct">{pct}</span>
              </span>
            ))}
          </span>
        </Specimen>
        <Specimen label="过期 · 随行调淡 0.45">
          <span className="gallery-row gallery-faces--dim">
            {FACES.map(([face, level]) => (
              <UsageFace key={face} face={face} level={level} />
            ))}
          </span>
        </Specimen>
      </Block>

      <Block
        name="Indicator"
        guide="开着 / 在生效，只在看不到开关的地方（侧栏 Codex 后）｜ 别的颜色含义不用橙"
      >
        <Specimen label="开着">
          <span className="gallery-row">
            Codex <Indicator label="有能力开着、在生效" />
          </span>
        </Specimen>
      </Block>
    </Family>
  );
}
