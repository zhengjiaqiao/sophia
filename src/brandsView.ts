/// 设置「显示哪些 agent」一个品牌一个勾（#251，画板第 4 屏；GLOSSARY「品牌」「产品」）的纯逻辑：
/// 悬停提示框列这个品牌已装的产品（#313 R14），图标取哪个产品的，勾了几个、满了按下说什么（R13、R15）。
/// 不碰 api、不产 JSX，tests/settings-brands.test.ts 直接测
import { listText, t, type MessageKey } from "./i18n.ts";
import type { BrandStatus, HarnessStatus } from "./types.ts";
import type { ColumnBadge } from "./ui/icons.tsx";
import harnessTable from "../crates/core/data/harnesses.json" with { type: "json" };

/// 产品名按界面语言写的那几个（桌面版在中文里叫「桌面应用」「桌面版」，GLOSSARY「产品」）；其余就是 core 给的名字
const LOCALIZED: Record<string, MessageKey> = {
  "claude-desktop": "settings.agents.product.claudeDesktop",
  "kimi-desktop": "settings.agents.product.kimiDesktop",
};

/// 产品在界面上的名字：中文里另有叫法的按界面语言写（`Kimi 桌面版`），其余就是 core 给的名字 `name`。
/// 设置、安装页勾选行、skill 页合成列的列头都经它，同一个产品处处同名
export const productLabel = (id: string, name: string): string => {
  const key = LOCALIZED[id];
  return key ? t(key) : name;
};

/// 同一品牌占几列时，列头这一列标志右下角的角标（#494 列头 B′，取代 #468、#482 标志下的小字）：Code / CLI 带框终端、
/// Desktop / 桌面版 显示器、Trae 国际版 地球；Trae CN 不挂（国际版挂了地球，没挂的就是 CN），只有一列的品牌不挂。
/// MCP 页与 SKILLS 页的合组共用；只画图标的 agent 组（提示条、选择行、目标框）经 `iconGroupBadges` 用同一套
const BADGES: Record<string, ColumnBadge> = {
  "claude-code": "terminal",
  "kimi-cli": "terminal",
  "claude-desktop": "monitor",
  "kimi-desktop": "monitor",
  trae: "globe",
};

export const productBadge = (id: string): ColumnBadge | undefined => BADGES[id];

/// 产品 → 品牌（只记不止一个产品的品牌）：core 的产品表 `harnesses.json` 的 `brand` 在构建期读进来，与 core 同一份，
/// 不另抄。只画图标的组里没有品牌名单可查（提示条的图标来自写入结果），按它认同品牌
const SHARED_BRAND: ReadonlyMap<string, string> = (() => {
  const products = (harnessTable.harnesses as ReadonlyArray<{ id: string; brand?: string }>).filter(
    (h): h is { id: string; brand: string } => h.brand !== undefined,
  );
  const size = (brand: string) => products.filter((h) => h.brand === brand).length;
  return new Map(products.filter((h) => size(h.brand) > 1).map((h) => [h.id, h.brand]));
})();

/// 只画图标、代表具体产品的一组 agent 图标（结果提示条、Skills 选择行「所有 agent」键、目标框收起时，#500）里
/// 各图标的角标：**同一组里真的出现了同一品牌的几个产品**才挂，挂哪一枚同列头（`productBadge`）；
/// 只出现一个产品的品牌不挂（只写进 Claude Code：一枚星形就够）。返回 id → 角标，不挂的不在里面
export function iconGroupBadges(ids: ReadonlyArray<string>): Map<string, ColumnBadge> {
  const out = new Map<string, ColumnBadge>();
  for (const id of ids) {
    const brand = SHARED_BRAND.get(id);
    const badge = productBadge(id);
    if (brand === undefined || badge === undefined) continue;
    if (ids.some((other) => other !== id && SHARED_BRAND.get(other) === brand)) out.set(id, badge);
  }
  return out;
}

const productName = (id: string, products: ReadonlyArray<HarnessStatus>): string =>
  productLabel(id, products.find((p) => p.id === id)?.displayName ?? id);

/// 品牌下已装的产品：`Claude Code、Claude 桌面应用`。只装了一个（或没装）时不写——名字就是那个产品
export function brandProductsLine(
  brand: BrandStatus,
  products: ReadonlyArray<HarnessStatus>,
): string | null {
  if (brand.installedProducts.length < 2) return null;
  return listText(brand.installedProducts.map((id) => productName(id, products)));
}

/// 品牌的图标：第一个已装的产品的（同品牌的产品同一个标志）；没装取表里第一个产品
export function brandIconId(brand: BrandStatus, products: ReadonlyArray<HarnessStatus>): string {
  return brand.installedProducts[0] ?? products.find((p) => p.brand === brand.id)?.id ?? brand.id;
}

/// 品牌格的悬停提示框：`包括 Claude Code、Claude 桌面应用`（#313 R14，取代名字下的一行小字，网格等高）；
/// 只装了一个（或没装）时不出
export function brandIncludesTip(
  brand: BrandStatus,
  products: ReadonlyArray<HarnessStatus>,
): string | null {
  const line = brandProductsLine(brand, products);
  return line === null ? null : t("settings.agents.includes", { products: line });
}

/// 已勾了几个（按品牌数，只数已安装的）：设置行右端的 `已选 N / 上限`（#313 R13）
export const shownBrandCount = (brands: ReadonlyArray<BrandStatus>): number =>
  brands.filter((b) => b.installed && b.enabled).length;

/// 名额满了（DESIGN「Patterns › 名额满了」，#313 R15）：勾满上限时，没勾的已安装品牌照常画，
/// 按下不勾上、当即说这一句；能勾（没满，或它本来勾着——取消它就是腾位置）是 null
export function brandRefuseReason(
  brand: BrandStatus,
  brands: ReadonlyArray<BrandStatus>,
  max: number,
): string | null {
  if (brand.enabled || !brand.installed) return null;
  return shownBrandCount(brands) >= max ? t("settings.agents.fullReason", { max }) : null;
}
