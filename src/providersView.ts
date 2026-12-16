import { listText, t, tn } from "./i18n.ts";
import type { ProviderAdded, ProviderPreset, ProviderRow } from "./types.ts";

/// 全局模型提供商页的纯逻辑（#252，ADR 0003；2026-10-08 起只管连接）：行上的一行字、加完的提示条、
/// 名称规则、删除的确认、拿不到列表的灰面板。组件只画，不自己拼句子

/// 地址去掉协议头与末尾斜杠（`api.moonshot.cn/v1`）
export function displayAddress(url: string): string {
  return url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\/$/, "");
}

const HAN = /\p{Script=Han}/u;

/// 提供商行的第二行：`地址 · 获取到 N 个模型`；正在获取（`fetching`）时 `地址 · 正在获取模型`；
/// 获取失败（`failed`）时只写地址——密钥无效的由页面在后面接 `! 密钥无效`，别的原因下面那块灰面板说，
/// 不再挂上一次的旧数（画板「提供商列表」）
export function providerSubline(row: ProviderRow, fetching = false, failed = false): string {
  if (fetching) return `${displayAddress(row.baseUrl)} · ${t("models.providers.fetching")}`;
  if (failed) return displayAddress(row.baseUrl);
  return `${displayAddress(row.baseUrl)} · ${tn("models.providers.fetched", row.total)}`;
}

/// 加完一家的提示条（R2）：`已加上 Kimi，获取到 4 个模型`；没拿到列表（`total` 为 null）只说 `已加上 Kimi`
export function addedLead(added: Pick<ProviderAdded, "name">, total: number | null): string {
  const name = HAN.test(added.name)
    ? t("models.providers.cjkName", { name: added.name })
    : added.name;
  if (total === null) return t("models.providers.added", { name });
  return tn("models.providers.addedFetched", total, { name });
}

/// 这一行获取失败了没有：上次获取失败（后端记在那一行上），或刚才这一下失败了
export function fetchFailed(row: ProviderRow, justFailed: boolean): boolean {
  return justFailed || row.unreachable !== null;
}

/// 获取失败那块灰面板「!」里的原文：后端记下的优先（改完密钥保存后它已是新的一次，#447 U07-03），
/// 没有时用刚才这一下拿到的，再没有用后端那一句
export function fetchDetail(row: ProviderRow, justFailed?: string): string | undefined {
  return row.unreachableDetail ?? justFailed ?? row.unreachable ?? undefined;
}

/// 要不要接「无法从这个地址获取模型列表」那块灰面板：获取失败、且不是密钥无效——密钥无效只在第二行地址后面
/// 写 `! 密钥无效`，不起面板、不放键，行尾的铅笔就是去改密钥的地方（2026-10-08 产品负责人，画板 v66）
export function fetchPanel(row: ProviderRow, justFailed: boolean): boolean {
  return fetchFailed(row, justFailed) && !row.keyInvalid;
}

/// 第二行地址后面接的密钥问题（`· ! 密钥无效`，DESIGN「模型提供商页」）：没有密钥、密钥读不出、密钥无效，
/// 都接在这里，写法同 `! 密钥无效`——不起面板、不放键，行尾的铅笔就是去改密钥的地方（#472 Q2，取代「灰面板 + 编辑」）。
/// `!` 里的原文：读不出时是系统原文，无效时是那次请求的原文。正在获取时不说无效（结果马上就变）；没有问题为 null
export function keyProblem(
  row: ProviderRow,
  fetching = false,
): { text: string; detail: string | null } | null {
  if (row.key === "missing") return { text: t("models.gateway.noKey"), detail: null };
  if (row.key === "unreadable") {
    return {
      text: row.keyProblem ?? t("models.gateway.keyUnreadable"),
      detail: row.keyProblemDetail,
    };
  }
  if (row.keyInvalid && !fetching) {
    return { text: t("models.providers.keyInvalid"), detail: row.unreachableDetail };
  }
  return null;
}

// ===== 添加 / 编辑弹窗（画板第 9 屏） =====

/// 弹窗里填的三项
export interface ProviderDraft {
  name: string;
  baseUrl: string;
  key: string;
}

/// 有没有没保存的改动（Esc / 取消先问一次丢弃）：添加时选了预设、一字没动不算，填了密钥或改了预设填好的名称、地址算；
/// 自定义的填了名称或地址算。编辑时对照那一家现在的名称与地址，填了新密钥也算
export function draftDirty(
  row: ProviderRow | null,
  preset: ProviderPreset | "custom" | null,
  draft: ProviderDraft,
): boolean {
  if (draft.key.trim() !== "") return true;
  if (row !== null) return draft.name.trim() !== row.name || draft.baseUrl.trim() !== row.baseUrl;
  if (preset === null) return false;
  if (preset === "custom") return draft.name.trim() !== "" || draft.baseUrl.trim() !== "";
  return draft.name !== preset.name || draft.baseUrl !== (preset.openai?.apiBase ?? "");
}

/// 密钥框下那一句（走查 2026-10-08）：填的东西不像密钥（去首尾空白后含空白字符、或不到 8 位，同后端
/// `keystore::validate_shape`，原话也是同一句）时说明，空着或像密钥为 null。常见的误操作是剪贴板里其实是一条命令
export function keyShapeText(key: string): string | null {
  const secret = key.trim();
  if (secret === "") return null;
  if (/\s/.test(secret) || [...secret].length < 8) return t("models.secrets.invalidShape");
  return null;
}

/// 密钥框里这一下改动要不要当场判断形状（产品负责人 2026-10-08：不边打边报）：一次进来多个字符（粘贴、选中后
/// 粘贴替换）当场判断；逐个打、删字等离开密钥框或停手 0.4 秒。比较前后去掉相同的头尾，剩下的就是这一下进来的
export function keyChecksNow(prev: string, next: string): boolean {
  const a = [...prev];
  const b = [...next];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail += 1;
  return b.length - head - tail > 1;
}

/// 密钥框下那一句：只说判断过的那一份（`checked`，粘贴、离开密钥框、停手 0.4 秒时记下）；还在打就不说。
/// 保存键的禁用不等这个，照旧实时（`saveBlocked`）
export function keyHintText(key: string, checked: string): string | null {
  return checked === key ? keyShapeText(key) : null;
}

/// 保存按不了的原因（禁用键按下即说）：先填地址；添加时先粘贴密钥；密钥不像密钥（编辑时留空＝不改，不查）；
/// 同名那一句。能保存为 null
export function saveBlocked(input: {
  adding: boolean;
  baseUrl: string;
  key: string;
  taken: string | null;
}): string | null {
  if (input.baseUrl.trim() === "") return t("models.form.needUrl");
  if (input.adding && input.key.trim() === "") return t("models.enable.needsKey");
  return keyShapeText(input.key) ?? input.taken;
}

/// 名称为空时的默认名称：地址的主体（主机名去掉 `api.` / `www.` 后的第一段，IP 原样）。
/// 只给占位与提前查同名用；真正的名字由后端定（core `model_providers::default_name`，同一规则）
export function defaultNameFor(url: string): string | null {
  let host: string;
  try {
    host = new URL(url.trim()).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === "") return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[")) return host;
  const labels = host.split(".").filter((l) => l !== "");
  while (labels.length > 1 && (labels[0] === "api" || labels[0] === "www")) labels.shift();
  return labels[0] ?? null;
}

/// 自定义表单名称框的占位：`比如：我的中转（不填就叫 relay）`；地址还认不出时只写前半句
export function customNamePlaceholder(url: string): string {
  const name = defaultNameFor(url);
  return name === null
    ? t("models.providers.namePlaceholder")
    : t("models.providers.namePlaceholderDefault", { name });
}

/// 同名不让保存：已经有一家叫这个名字（去首尾空白、不分大小写；`exceptId` 是正在改的那一家）时的那句，没有为 null。
/// 名称空着时按地址的默认名查（给了 `url`）
export function nameTakenText(
  rows: ProviderRow[],
  name: string,
  exceptId: string | null,
  url?: string,
): string | null {
  const wanted = (name.trim() === "" && url !== undefined ? (defaultNameFor(url) ?? "") : name)
    .trim()
    .toLowerCase();
  if (wanted === "") return null;
  const taken = rows.find((r) => r.id !== exceptId && r.name.trim().toLowerCase() === wanted);
  return taken ? t("models.providers.nameTaken", { name: taken.name }) : null;
}

/// 删除一家的确认：点名选了它的模型的 agent，说清密钥一并删除且无法恢复
export function removeConfirm(
  row: ProviderRow,
  nameOf: (agent: string) => string,
): { title: string; body: string } {
  return {
    title: t("models.providers.removeTitle", { name: row.name }),
    body:
      row.agents.length > 0
        ? tn("models.providers.removeBodyUsed", row.agents.length, {
            agents: listText(row.agents.map(nameOf)),
          })
        : t("models.providers.removeBody"),
  };
}
