// 各种上限集中在这里；改了记得同步 README 与客户端

/** 与 wrangler.jsonc 里 ratelimits.simple.limit 一致（每 IP 每 60 秒） */
export const RATE_LIMIT_PER_MINUTE = 30;
export const RATE_LIMIT_PERIOD_SECONDS = 60;

export const DAILY_MAX_BYTES = 4 * 1024;
export const EVENT_MAX_BYTES = 64 * 1024;
export const EVENT_BODY_MAX_BYTES = 32 * 1024;
/** 同一台电脑每天最多收几条事件 */
export const EVENTS_PER_INSTALL_PER_DAY = 20;

// 短字段只收可打印 ASCII，按字节限长（库容按字节算，多字节字符会把账算小）
export const VERSION_MAX_BYTES = 32;
export const OS_MAX_BYTES = 32;
export const ARCH_MAX_BYTES = 16;
export const SIGNATURE_MAX_BYTES = 128;

/**
 * 每天（按收到时的 UTC 日）最多新来几台没见过的电脑。见过的电脑（installs 表里有）新的一天、
 * 补报都不受它限；安装 ID 可以随便造，这是挡刷库的兜底，给真实用户留足余量
 */
export const NEW_INSTALLS_PER_DAY = 20_000;

/*
 * 容量预算：账上按「各列实际字节 + 每行固定开销」记（触发器在真写入、删除时记，定时任务按剩下的重算），
 * 存满了按时间淘汰最旧的再收（每日上报只淘汰已经不再收的日子，先并进按天汇总；见 ingest.ts、feedback.ts）。
 * 固定开销存在 budget 表的配置行里（见迁移），是用最大尺寸的行实测后取的上界（test/capacity.test.ts 把关），
 * 含索引里重复存的列、页内碎片、名额 / 电脑表的附带行。
 * 两处运行各用一套（env.BUDGETS，没有时是 Worker 的）
 */
export interface StoreBudgets {
  /** 每日上报（含 installs） */
  daily: number;
  /** 错误事件 */
  event: number;
  /** daily_summary、daily_new、daily_kind 等没进预算的表的预留（只用于核算库最大多大） */
  reserve: number;
  /** 反馈库：截图（按存的 base64 字节记） */
  shot: number;
  /** 反馈库：反馈的各列 */
  feedback: number;
}

const MiB = 1024 * 1024;

/** Worker（D1 免费档单库 500 MB）：上报库三项之和 350 MB 以内，反馈库两项 416 MiB（约 436 MB） */
export const WORKER_BUDGETS: StoreBudgets = { daily: 240 * MiB, event: 80 * MiB, reserve: 30 * MiB, shot: 384 * MiB, feedback: 32 * MiB };

/**
 * 服务器版（盘空 35G，#554）：每个实例两个库合计 1.25 GiB。每天备份一份、留 7 天，备份当天会多出一份，
 * 最坏是两个实例（prod、test）× 9 份 ≈ 22.5 GiB，留 10G 以上给系统、日志与官网（test/capacity.test.ts 把关）
 */
export const SERVER_BUDGETS: StoreBudgets = { daily: 448 * MiB, event: 128 * MiB, reserve: 64 * MiB, shot: 576 * MiB, feedback: 64 * MiB };

/**
 * 按 IP 每天（收到时的 UTC 日）的限额，只数真存下的（#554）：服务器版进程内计数（env.QUOTA，src/quota.ts）；
 * Worker 的实例随时换、各机房各算各的，进程内计数没有意义，那边没有这个绑定。
 * 国内运营商常让很多用户共用一个出口 IP（CGNAT），额度按「一个出口后面有几十台装了 Sophia 的电脑」留余量。
 * 反馈与截图超了回 429 daily_quota；每日上报与事件超了回 202 stored:false（同一行再报的更新照样收）
 */
export const IP_DAILY_QUOTA = {
  feedback: 10,
  /** 截图一放进小窗就传，删了再放也算，比反馈的 3 倍多留些 */
  shot: 40,
  /** 没见过的安装 ID */
  install: 50,
  /** 新建的每日上报行（一个安装 ID 能补报 33 个日期） */
  daily: 500,
  event: 100,
} as const;
export type QuotaKind = keyof typeof IP_DAILY_QUOTA;
/** 进程内最多记多少个 IP；记满了之后新来的 IP 合用一份额度（内存有上限） */
export const IP_QUOTA_MAX_KEYS = 100_000;

/** 单个类别一天的次数，超过的按这个数记 */
export const COUNT_MAX = 100_000;
/** 每日上报的日期：最多早 31 天；客户端本地日期可能比 UTC 早一天 */
export const DAILY_MAX_AGE_DAYS = 31;
export const DAILY_FUTURE_TOLERANCE_DAYS = 1;

/** 两层异常的类别。客户端（crates/core 的上报计数）用同一套键；加类别时两边一起改，服务端先部署 */
export const COUNT_KEYS = {
  self: ["panic", "pageFault", "uncaught", "internal"],
  external: ["network", "upstream", "writeFailure", "auth"],
} as const;

// ---- 用户反馈（单独的 D1 库 sophia-feedback，绑定 FB；与上面的预算互不相干） ----

/** 单张截图解码后的上限。客户端已缩到长边 1600 */
export const SHOT_MAX_BYTES = 1024 * 1024;
/**
 * 截图请求体是 JPEG 的标准 base64（带补齐），按原文存 TEXT：D1 绑定 / 读出 BLOB 都要在 Worker 里逐字节转数组，
 * 1 MiB 约 20–29 ms，超过免费档每次 10 ms CPU；字符串不用转。这是请求体（也是库里存的）最多的字节数
 */
export const SHOT_MAX_B64_BYTES = 4 * Math.ceil(SHOT_MAX_BYTES / 3);
/** 一条反馈的请求体（JSON） */
export const FEEDBACK_MAX_BYTES = 64 * 1024;
/** 反馈文字按字符（码点）数 */
export const FEEDBACK_TEXT_MAX_CHARS = 8000;
export const FEEDBACK_DIAGNOSTICS_MAX_BYTES = 32 * 1024;
export const FEEDBACK_MAX_SHOTS = 3;
/** 截图传上来多久之内能挂到反馈上；没挂上的过了这个时间由定时任务删掉 */
export const SHOT_ATTACH_WINDOW_MS = 24 * 60 * 60 * 1000;

/** 全站每天（按收到时的 UTC 日）最多收几张新截图、几条反馈：Worker 上限流不生效，靠它兜底 */
export const NEW_SHOTS_PER_DAY = 280;
export const FEEDBACK_PER_DAY = 200;
// 截图满了先删过期没挂上的、再按上传时间删已挂上反馈的；文字满了按收到时间删最旧的反馈（连同它的截图）。
// 每天新截图上限 × 单张存下的上限（280 × 约 1.34 MiB ≈ 375 MiB）小于两边的截图预算，一天刷不满
