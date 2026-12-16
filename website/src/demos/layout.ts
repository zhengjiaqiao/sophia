/// 三块演示的版式档位（纯逻辑，浏览器与测试共用）：版式只在两处换——页面宽 ≤ 980px 叠成一栏
/// （sections.css 的 `@container site`），舞台宽 ≤ 520px 换窄版（`@container demo`）。
/// 改窗口大小时跨过其中一处才按新版式重画（从当前状态画，不复位），同一档里只重新摆位置。

export const SITE_STACK = 980;
export const DEMO_NARROW = 520;

/// 一个档位：两栏还是一栏、舞台宽版还是窄版（断点本身归窄的一档，同 max-width）
export const demoLayout = (siteW: number, stageW: number): string =>
  `${siteW <= SITE_STACK ? "stack" : "cols"}-${stageW <= DEMO_NARROW ? "narrow" : "wide"}`;

export const onResize = (prev: string, next: string): "rebuild" | "relayout" =>
  prev === next ? "relayout" : "rebuild";
