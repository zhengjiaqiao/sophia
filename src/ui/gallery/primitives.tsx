import {
  AgentIcon,
  IconArrowLeft,
  IconCannot,
  IconChevronDown,
  IconClose,
  IconDash,
  IconDownload,
  IconEdit,
  IconEye,
  IconGrip,
  IconLeave,
  IconPlus,
  IconSearch,
  IconSettings,
  IconSortArrow,
  IconTick,
  IconTrash,
  IconTriangleAlert,
  IconUpgrade,
  Mono,
} from "../index.ts";
import type { ReactNode } from "react";
import { Block, Family, Specimen } from "./Gallery.tsx";

const ICONS: Array<[string, ReactNode]> = [
  ["IconSettings 设置", <IconSettings />],
  ["IconEdit 编辑", <IconEdit />],
  ["IconTrash 删除", <IconTrash />],
  ["IconPlus 添加", <IconPlus />],
  ["IconClose 关掉", <IconClose />],
  ["IconArrowLeft 返回", <IconArrowLeft />],
  ["IconSearch 搜索", <IconSearch />],
  ["IconEye 看一眼", <IconEye />],
  ["IconCannot 做不成", <IconCannot />],
  ["IconTriangleAlert 异常（全应用唯一）", <IconTriangleAlert />],
  ["IconDownload 下载", <IconDownload />],
  ["IconUpgrade 升级", <IconUpgrade />],
];

const MARKS: Array<[string, ReactNode]> = [
  ["IconTick 对勾", <IconTick />],
  ["IconChevronDown ˅", <IconChevronDown />],
  ["IconLeave ↗", <IconLeave />],
  ["IconSortArrow ↑", <IconSortArrow />],
  ["IconSortArrow ↓", <IconSortArrow desc />],
  ["IconDash 半选", <IconDash />],
  ["IconGrip 排序拉手", <IconGrip />],
];

const AGENTS: Array<[string, string]> = [
  ["claude-code", "Claude Code"],
  ["codex", "Codex"],
  ["cursor", "Cursor"],
  ["gemini-cli", "Gemini CLI"],
  ["windsurf", "Windsurf"],
];

/// 图标与排版原语
export function PrimitivesFamily() {
  return (
    <Family
      id="primitives"
      title="图标与排版原语"
      lead="词表里的图标一律 16 画布、1.4 描边、currentColor；小记号固定 10；agent 图标单色；文字一律原样、不大写；id 与路径只用等宽。"
    >
      <Block
        name="icons · 词表"
        guide="用户在别的软件里见过同一个图形做同一件事才用图标；词表外写字"
      >
        {ICONS.map(([label, icon]) => (
          <Specimen key={label} label={label}>
            {icon}
          </Specimen>
        ))}
        <Specimen label="同一枚按比例缩：+ 12 / × 12 / × 9">
          <span className="gallery-row">
            <IconPlus size={12} />
            <IconClose size={12} />
            <IconClose size={9} />
          </span>
        </Specimen>
      </Block>

      <Block
        name="icons · 小记号"
        guide="固定 10px 的状态与方向记号（对勾、展开、离开、排序、半选）"
      >
        {MARKS.map(([label, icon]) => (
          <Specimen key={label} label={label}>
            {icon}
          </Specimen>
        ))}
      </Block>

      <Block
        name="AgentIcon"
        guide="agent 身份的图形；没有标志时降级成首字母方块，可以单独出现（列头只画图标），首字母撞了写两个字母"
      >
        {AGENTS.map(([id, name]) => (
          <Specimen key={id} label={`${name} · 16 / 24`}>
            <span className="gallery-row">
              <AgentIcon id={id} name={name} />
              <AgentIcon id={id} name={name} size={24} />
            </span>
          </Specimen>
        ))}
      </Block>

      <Block name="Mono" guide="id、路径、版本号：等宽 12、可拖选、主目录写成 ~">
        <Specimen label="路径（任意处折行）" width={260}>
          <Mono path>
            /Users/me/Library/Application Support/WeiboAP/agent_1776847465710_a/skills
          </Mono>
        </Specimen>
        <Specimen label="句子里（inherit）">
          <span className="gallery-sentence">
            已加到{" "}
            <Mono inherit path>
              /Users/me/code/CardBox/.mcp.json
            </Mono>
          </span>
        </Specimen>
        <Specimen label="只能截断的一行" width={160}>
          <Mono truncate>anthropic/claude-opus-4-6</Mono>
        </Specimen>
      </Block>
    </Family>
  );
}
