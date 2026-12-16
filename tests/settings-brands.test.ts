/// 设置「显示哪些 agent」按品牌勾（#251，画板第 4 屏；src/brandsView.ts）
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { setLocale, t } from "../src/i18n.ts";
import {
  brandIconId,
  brandIncludesTip,
  brandProductsLine,
  brandRefuseReason,
  iconGroupBadges,
  productBadge,
  shownBrandCount,
} from "../src/brandsView.ts";
import type { BrandStatus, HarnessStatus } from "../src/types.ts";

const product = (id: string, displayName: string, brand: string): HarnessStatus => ({
  id,
  displayName,
  brand,
  brandName: brand,
  enabled: true,
  installed: true,
  skills: true,
  mcp: true,
});
const PRODUCTS = [
  product("claude-code", "Claude Code", "claude"),
  product("claude-desktop", "Claude Desktop", "claude"),
  product("codex", "Codex", "codex"),
  product("kimi-cli", "Kimi Code", "kimi"),
  product("kimi-desktop", "Kimi Desktop", "kimi"),
];
const brand = (id: string, name: string, installedProducts: string[]): BrandStatus => ({
  id,
  name,
  enabled: true,
  installed: installedProducts.length > 0,
  installedProducts,
});

test("勾选行下的小字：列这个品牌已装的产品；只装了一个（或一个都没装）时不写", () => {
  const claude = brand("claude", "Claude", ["claude-code", "claude-desktop"]);
  assert.equal(brandProductsLine(claude, PRODUCTS), "Claude Code、Claude 桌面应用");
  const kimi = brand("kimi", "Kimi", ["kimi-cli", "kimi-desktop"]);
  assert.equal(brandProductsLine(kimi, PRODUCTS), "Kimi Code、Kimi 桌面版");
  assert.equal(brandProductsLine(brand("claude", "Claude", ["claude-desktop"]), PRODUCTS), null);
  assert.equal(brandProductsLine(brand("codex", "Codex", ["codex"]), PRODUCTS), null);
  assert.equal(brandProductsLine(brand("amp", "Amp", []), PRODUCTS), null);
  try {
    setLocale("zh-Hant");
    assert.equal(brandProductsLine(claude, PRODUCTS), "Claude Code、Claude 桌面應用");
    setLocale("en");
    assert.equal(brandProductsLine(claude, PRODUCTS), "Claude Code and Claude Desktop");
    assert.equal(brandProductsLine(kimi, PRODUCTS), "Kimi Code and Kimi Desktop");
  } finally {
    setLocale("zh-Hans");
  }
});

test("品牌的图标取它第一个产品的（Claude 用 Claude 的标志）；只装了后一个时取装了的那个", () => {
  assert.equal(brandIconId(brand("claude", "Claude", ["claude-code"]), PRODUCTS), "claude-code");
  assert.equal(
    brandIconId(brand("claude", "Claude", ["claude-desktop"]), PRODUCTS),
    "claude-desktop",
  );
  // 没装：取表里第一个产品；表里也没有（不该发生）就用品牌 id
  assert.equal(brandIconId(brand("kimi", "Kimi", []), PRODUCTS), "kimi-cli");
  assert.equal(brandIconId(brand("x", "X", []), PRODUCTS), "x");
});

test("这一栏改名，灰字说只管 skill、MCP 两页（画板第 4 屏）", () => {
  assert.equal(t("settings.agents.label"), "显示哪些 agent");
  assert.equal(
    t("settings.agents.note", { max: 4 }),
    "最多显示 4 个，MCP 页只显示其中支持 MCP 的",
  );
});

test("品牌格的悬停提示框：包括这个品牌已装的产品；只装了一个时不出（#313 R14）", () => {
  const claude = brand("claude", "Claude", ["claude-code", "claude-desktop"]);
  assert.equal(brandIncludesTip(claude, PRODUCTS), "包括 Claude Code、Claude 桌面应用");
  assert.equal(brandIncludesTip(brand("codex", "Codex", ["codex"]), PRODUCTS), null);
  try {
    setLocale("en");
    assert.equal(brandIncludesTip(claude, PRODUCTS), "Includes Claude Code and Claude Desktop");
    setLocale("zh-Hant");
    assert.equal(brandIncludesTip(claude, PRODUCTS), "包括 Claude Code、Claude 桌面應用");
  } finally {
    setLocale("zh-Hans");
  }
});

// #313 R15、DESIGN「Patterns › 名额满了」：勾满上限时没勾的照常画，按下不勾上、当即说原因；取消一个后能勾
test("名额满了：勾满上限时没勾的已安装品牌按下说「最多显示 N 个，先取消一个」；勾着的、没装的不拦；取消一个后能勾", () => {
  const on = (id: string, enabled: boolean, installed = true): BrandStatus => ({
    ...brand(id, id, installed ? [id] : []),
    enabled,
  });
  const full = [
    on("a", true),
    on("b", true),
    on("c", true),
    on("d", true),
    on("e", false),
    on("x", false, false),
  ];
  assert.equal(shownBrandCount(full), 4);
  assert.equal(brandRefuseReason(full[4], full, 4), "最多显示 4 个，先取消一个");
  // 勾着的照常能取消（取消就是腾位置）；没装的不在勾选网格里
  assert.equal(brandRefuseReason(full[0], full, 4), null);
  assert.equal(brandRefuseReason(full[5], full, 4), null);
  // 取消一个：e 能勾了
  const freed = full.map((b) => (b.id === "a" ? { ...b, enabled: false } : b));
  assert.equal(shownBrandCount(freed), 3);
  assert.equal(brandRefuseReason(freed[4], freed, 4), null);
  // 上限读自 core，数字跟着它走
  const eight = [
    ...full,
    on("f", true),
    on("g", true),
    on("h", true),
    on("i", true),
    on("j", false),
  ];
  assert.equal(brandRefuseReason(eight[4], eight, 8), "最多显示 8 个，先取消一个");
  // 没装的勾着（旧数据）不占名额
  assert.equal(shownBrandCount([on("y", true, false)]), 0);
});

test("名单那一行右端的计数：已选 N / 上限（#313 R13）", () => {
  assert.equal(t("settings.agents.count", { n: 3, max: 4 }), "已选 3 / 4");
});

test("只画图标的组（#500）：同一组里出现同品牌几个产品才挂角标，挂哪枚同列头；Trae CN 不挂、单个产品不挂", () => {
  const badges = (ids: string[]) => Object.fromEntries(iconGroupBadges(ids));
  assert.deepEqual(badges(["claude-code", "claude-desktop", "codex"]), {
    "claude-code": "terminal",
    "claude-desktop": "monitor",
  });
  assert.deepEqual(badges(["kimi-cli", "kimi-desktop"]), {
    "kimi-cli": "terminal",
    "kimi-desktop": "monitor",
  });
  assert.deepEqual(badges(["trae", "trae-cn", "codex"]), { trae: "globe" });
  // 一个品牌只出现一个产品：不挂（另一个品牌出现两个照挂）
  assert.deepEqual(badges(["claude-code", "codex"]), {});
  assert.deepEqual(badges(["trae", "kimi-cli", "kimi-desktop"]), {
    "kimi-cli": "terminal",
    "kimi-desktop": "monitor",
  });
  assert.deepEqual(badges(["trae-cn"]), {});
});

test("同品牌按 core 的 harnesses.json 认（#500）：每个多产品品牌放在一组里，挂角标的正好是有 `productBadge` 的那几个、至多一个不挂；不同品牌各一个放一组不挂", () => {
  const data = JSON.parse(readFileSync("crates/core/data/harnesses.json", "utf8"));
  const list: { id: string; brand?: string }[] = data.harnesses;
  const byBrand = new Map<string, string[]>();
  for (const h of list)
    byBrand.set(h.brand ?? h.id, [...(byBrand.get(h.brand ?? h.id) ?? []), h.id]);
  const shared = [...byBrand.values()].filter((ids) => ids.length > 1);
  assert.ok(shared.length >= 3);
  for (const ids of shared) {
    const got = iconGroupBadges(ids);
    // 品牌加了第三个产品、某个产品没有角标：这里对不上
    assert.deepEqual(
      [...got.keys()],
      ids.filter((id) => productBadge(id) !== undefined),
      ids.join("、"),
    );
    assert.ok(got.size >= ids.length - 1, `${ids.join("、")} 不止一个产品没有角标，认不出谁是谁`);
    assert.equal(new Set(got.values()).size, got.size, `${ids.join("、")} 角标重复`);
  }
  // 有角标的产品都属于多产品品牌（产品挪出品牌时 `productBadge` 要跟着删）
  for (const h of list)
    if (productBadge(h.id) !== undefined)
      assert.ok(
        shared.some((ids) => ids.includes(h.id)),
        `${h.id} 不在多产品品牌里却有角标`,
      );
  // 不同品牌的产品两两一组：都不挂
  const firsts = [...byBrand.values()].map((ids) => ids[0]);
  for (const a of firsts)
    for (const b of firsts)
      if (a !== b) assert.deepEqual(Object.fromEntries(iconGroupBadges([a, b])), {}, `${a} + ${b}`);
});
