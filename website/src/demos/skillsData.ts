/// skill 区「发现」三张卡的数据（只在构建时用）：取自应用随包的热门快照 crates/core/data/market/skills-popular.json
/// （真名、仓库、装过的人、是不是官方仓库），「装过的人」的写法照应用 src/market/discoverView.ts 的 installsText。
import snapshot from "../../../crates/core/data/market/skills-popular.json" with { type: "json" };
import { appTn } from "../lib/appCopy.ts";
import type { Lang } from "../lib/langs.ts";
import { POPULAR_NAMES } from "./skillsDemo.ts";

export interface PopularCard {
  name: string;
  repo: string;
  official: boolean;
  installs: number;
}

export const POPULAR: PopularCard[] = POPULAR_NAMES.map((name) => {
  const s = snapshot.skills.find((x) => x.name === name);
  if (!s) throw new Error(`skill ${name} not in the bundled snapshot`);
  return {
    name,
    repo: s.repo,
    official: snapshot.officialRepos.includes(s.repo),
    installs: s.installs,
  };
});

/// 「376.4 万人安装过」/「812 人安装过」/「3.8M installs」：中文一万起按「万」写（一位小数，去掉 .0），其他语言按 Intl 紧凑写法
export function installsText(lang: Lang, n: number): string {
  const count = Math.round(n);
  if (!lang.startsWith("zh")) {
    const text = new Intl.NumberFormat(lang, { notation: "compact" }).format(count);
    return appTn(lang, "market.installs.people", count, { value: text });
  }
  if (n < 10_000) return appTn(lang, "market.installs.people", count, { value: String(count) });
  const value = Math.round(n / 1_000) / 10;
  const text = value >= 1_000 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, "");
  return appTn(lang, "market.installs.peopleWan", count, { value: text });
}
