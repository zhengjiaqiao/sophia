import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api } from "./api.ts";
import { bodyLayer } from "./bodyLayer.tsx";
import { t } from "./i18n.ts";
import { copyDetails } from "./diagnostics.ts";
import { parseBackendError } from "./backendError.ts";
import { PresetPicker } from "./PresetPicker.tsx";
import { usePresets } from "./presets.ts";
import type { Proceed } from "./shell/leaveGuard.ts";
import { keysLink, pickedName, presetHost } from "./presetView.ts";
import { providerIconId } from "./providerBrand.ts";
import {
  customNamePlaceholder,
  draftDirty,
  keyChecksNow,
  keyHintText,
  nameTakenText,
  saveBlocked,
} from "./providersView.ts";
import type { ProviderAdded, ProviderPreset, ProviderRow } from "./types.ts";
import {
  AddButton,
  AgentIcon,
  BusySlot,
  Button,
  Confirm,
  FloatingToast,
  FormDialog,
  NoticePanel,
  TextField,
  Toast,
} from "./ui/index.ts";

/// 添加 / 编辑模型提供商的弹窗（画板 9UGdeLt4rvg2dm8SpStvHo 第 9 屏；DESIGN「页面还是弹层」填短表单、
/// 「模型提供商页 › 加一家」）。外壳是 `FormDialog`（宽 480；点遮罩、Esc 与 `取消` 收起，有改动先问）。
/// 只有连接信息（2026-10-08，spec models-rework R2、R4）：没有模型列表、没有「试一下再启用」。
///
/// - 添加：先在弹窗里选预设（或 `自定义地址…`），选了换成 `提供商 名字 主机名 · 换一家`（自定义写 `自定义地址`，
///   不带省略号）；名称、地址、密钥三栏。保存时先获取一次模型列表（`正在保存`）：密钥被拒不存，锚在 `保存` 下的
///   提示条说「输入的密钥无效」（只改了地址、拿存着的试的说「已保存的密钥无效」）（会自己走），弹窗不关；别的原因拿不到照样存（那一行说原因）
/// - 密钥不像密钥（含空白、不到 8 位）：框下就地一句（粘贴当场说，手打等离开密钥框或停手 0.4 秒），
///   `保存` 禁用并说同一句（禁用照旧实时）
/// - 编辑：只有名称、地址、密钥（留空＝不改）；改了地址或密钥，同上先获取一次
/// - 有没保存的改动时 Esc / `取消` / 点遮罩（或壳要换页、退出，`ask`）：弹窗先藏起来，只留一个确认框
///   `放弃对 X 的修改？`（添加时 `放弃添加模型提供商？`），`继续编辑`（默认键）把弹窗原样放回来、焦点回到原来那一栏，
///   `放弃` 一起收起（2026-10-08 画板 v58，参照 Claude）。改了又改回原样不算改动，直接收起
/// - 底部给以后的「高级设置」留一行位置，本次没有内容（#252）

const describe = (error: unknown) => parseBackendError(String(error));

/// 手打密钥时停手多久再判断形状（粘贴当场判断）
const KEY_CHECK_DELAY_MS = 400;

export interface ProviderDialogProps {
  /// 编辑的那一家；添加为 null
  row: ProviderRow | null;
  rows: ProviderRow[];
  onClose: () => void;
  /// 保存成了：新的名单（获取到的模型已并入）；`added` 是刚加的那一家，`total` 是获取到几个模型（没拿到为 null）
  onSaved: (rows: ProviderRow[], next: { added?: ProviderAdded; total?: number | null }) => void;
  /// 有没保存的改动（页面据此登记换页前先问）
  onDirty?: (dirty: boolean) => void;
  /// 壳要换页、弹窗里有没保存的改动：问完（保存成了或丢弃了）之后继续走的那一下
  ask?: Proceed | null;
  /// 问出来后用户继续编辑、取消了待定的退出：页面把登记的那一下收掉（弹窗里的那一问由弹窗自己收起）
  onWithdraw?: () => void;
  /// 一家提供商都没有时点 `选模型` 直接打开的（2026-10-08 画板 v60）：这个 agent 的显示名。标题换成
  /// `先加一家模型提供商`，下一句接上用户点的那一下（`给 Codex 选第三方模型，要先接上一家模型提供商。加好后接着选。`）
  firstFor?: string;
  /// 从选模型浮层里打开的（`+ 提供商`，或一家都没有时点 `选模型`）：密钥框下那句说保存后回到浮层接着选，
  /// 不说「到各 agent 的『选模型』里挑」——人已经在选模型里了（画板 v61「添加 · 选预设」、v60）
  inPicker?: boolean;
}

export function ProviderDialog({
  row,
  rows,
  onClose,
  onSaved,
  onDirty,
  ask = null,
  onWithdraw,
  firstFor,
  inPicker = false,
}: ProviderDialogProps) {
  const presets = usePresets();
  const fieldId = useId();
  const [preset, setPreset] = useState<ProviderPreset | "custom" | null>(
    row === null ? null : "custom",
  );
  const [presetQuery, setPresetQuery] = useState("");
  const [name, setName] = useState(row?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(row?.baseUrl ?? "");
  const [key, setKey] = useState("");
  /// 判断过形状的那一份密钥：粘贴当场记下，手打等离开密钥框或停手 0.4 秒（框下那一句不边打边报）
  const [keyChecked, setKeyChecked] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setKeyChecked(key), KEY_CHECK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [key]);
  const editKey = (next: string) => {
    edited();
    if (keyChecksNow(key, next)) setKeyChecked(next);
    setKey(next);
  };
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; detail?: string } | null>(null);
  /// 「密钥无效」提示条：第几次（0＝没有，同一句再出一次时换 key 重新出现）；`typed`＝被拒的是这次填的，
  /// 否则是只改了地址、拿存着的密钥试的
  const [keyToast, setKeyToast] = useState<{ n: number; typed: boolean }>({ n: 0, typed: true });
  /// Esc / 取消时有没保存的改动：问过一次了
  const [asking, setAsking] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error !== null) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  const adding = row === null;
  const dirty = draftDirty(row, preset, { name, baseUrl, key });
  useEffect(() => onDirty?.(dirty), [dirty, onDirty]);
  useEffect(() => () => onDirty?.(false), [onDirty]);
  const askingNow = asking || ask !== null;
  /// 用户在弹窗里动了输入：问的是退出（`ask.cancel`）就取消这次退出、那一问收起；之后保存不再接着退出。换页那条路的不带 cancel，不受影响
  const edited = () => {
    if (!ask?.cancel) return;
    ask.cancel();
    onWithdraw?.();
    setAsking(false);
  };

  const presetId = preset !== null && preset !== "custom" ? preset.id : undefined;

  const close = () => {
    onDirty?.(false);
    onClose();
  };
  /// Esc 与 `取消`：有改动先问一次，再按才收起
  const cancel = () => {
    if (saving) return;
    if (dirty && !askingNow) {
      setAsking(true);
      return;
    }
    close();
    ask?.();
  };

  const pick = (p: ProviderPreset) => {
    setPreset(p);
    setName(p.name);
    setBaseUrl(p.openai?.apiBase ?? "");
    setError(null);
  };
  /// `换一家`：回到预设名单，填过的清掉
  const change = () => {
    setPreset(null);
    setName("");
    setBaseUrl("");
    setKey("");
    setError(null);
    setAsking(false);
  };

  const title =
    firstFor !== undefined
      ? t("models.providers.firstTitle")
      : adding
        ? t("models.providers.formTitle")
        : t("models.providers.editTitle", { name: row.name });
  const lede =
    firstFor !== undefined ? (
      <p className="provider-dialog__lede">
        {t("models.providers.firstLede", { agent: firstFor })}
      </p>
    ) : null;

  // hook 都在这里：下面「选预设」那一步提前 return（2026-10-08 真机 React #310：写在 return 后面，选了预设 hook 数就变了）
  const asked = askingNow && !saving;
  // 那一问出来时记下焦点在哪一栏（弹窗随即藏起来），`继续编辑` 之后放回去。记的是弹窗里最后得到焦点的那一个：
  // 点遮罩时按下那一刻输入框就失焦了，问出来时 activeElement 已经是 body（2026-10-08 真机）
  const lastFocus = useRef<Element | null>(null);
  const focusBack = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (asked) focusBack.current = lastFocus.current;
  }, [asked]);
  useEffect(() => {
    if (asked) return;
    const back = focusBack.current;
    focusBack.current = null;
    if (back instanceof HTMLElement && back.isConnected) back.focus();
  }, [asked]);
  /// `继续编辑`：收起那一问；问的是换页、退出（`ask`）就取消那一次
  const keepEditing = () => {
    setAsking(false);
    if (ask !== null) {
      ask.cancel?.();
      onWithdraw?.();
    }
  };
  const discard = () => {
    close();
    ask?.();
  };

  if (preset === null) {
    return (
      <FormDialog
        title={title}
        onEscape={cancel}
        onVeil={cancel}
        onDismiss={close}
        stretch
        foot={
          <>
            {/* `+ 自定义地址` 吸底、在键区左端，`取消` 在右：看完名单、没有要的再自己填（同选模型浮层左栏底的
                `+ 提供商`；2026-10-08 产品负责人，画板 v64） */}
            <span className="provider-dialog__footlead">
              <AddButton
                noun={t("models.preset.custom")}
                label={t("models.preset.customLabel")}
                onClick={() => setPreset("custom")}
              />
            </span>
            <Button size="row" onClick={close}>
              {t("models.form.cancel")}
            </Button>
          </>
        }
      >
        <div className="provider-dialog provider-dialog--stretch">
          {lede}
          <div className="provider-dialog__field">
            <PresetPicker
              presets={presets}
              query={presetQuery}
              onQuery={setPresetQuery}
              onPick={pick}
              search={t("models.providers.presetSearch")}
              empty={t("models.providers.presetEmpty")}
            />
          </div>
        </div>
      </FormDialog>
    );
  }

  const fromPreset = preset !== "custom";
  const taken = nameTakenText(rows, name, row?.id ?? null, baseUrl);
  const blocked = saveBlocked({ adding, baseUrl, key, taken });
  const keyShape = keyHintText(key, keyChecked);
  const keysUrl = fromPreset ? keysLink(preset) : null;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      if (row === null) {
        const result = await api.providersAdd({
          name: name.trim(),
          baseUrl: baseUrl.trim(),
          key,
          preset: presetId,
        });
        onDirty?.(false);
        onSaved(result.providers, {
          added: result.added,
          total: result.fetched ? result.added.total : null,
        });
      } else {
        const next = await api.providersEdit({
          id: row.id,
          name: name.trim(),
          baseUrl: baseUrl.trim(),
          key: key === "" ? undefined : key,
        });
        onDirty?.(false);
        onSaved(next, {});
      }
      ask?.();
    } catch (e) {
      const parsed = describe(e);
      // 密钥被拒：刚点完的结果，锚在 `保存` 下的提示条（会自己走），填的都留着、改了再存（2026-10-08 画板 v56）
      if (parsed.code === "auth") {
        setKeyToast((was) => ({ n: was.n + 1, typed: key !== "" }));
      } else {
        setError({ message: parsed.message, detail: parsed.detail });
      }
      setSaving(false);
    }
  };

  // BusySlot 常驻、busy 走 prop：键忙闲都是同一颗，焦点不丢（#440）
  const saveKey = (
    <BusySlot busy={saving} label={t("models.form.saving")}>
      {blocked !== null && !saving ? (
        <Button variant="primary" size="row" disabled disabledReason={blocked}>
          {t("models.form.save")}
        </Button>
      ) : (
        <Button variant="primary" size="row" onClick={() => !saving && void save()}>
          {t("models.form.save")}
        </Button>
      )}
    </BusySlot>
  );

  // 提示条锚在 `保存` 上（同「填模型 id」锚在 `添加` 上），右沿对齐
  const saveSlot = (
    <span className="provider-dialog__save">
      {keyToast.n > 0 ? (
        <FloatingToast key={keyToast.n} align="end">
          <Toast
            kind="cannot"
            message={
              keyToast.typed
                ? t("models.providers.keyRejected")
                : t("models.providers.savedKeyRejected")
            }
            onDismiss={() => setKeyToast((was) => ({ ...was, n: 0 }))}
          />
        </FloatingToast>
      ) : null}
      {saveKey}
    </span>
  );

  return (
    <>
      <FormDialog
        title={title}
        onEscape={cancel}
        onVeil={cancel}
        hidden={asked}
        onDismiss={close}
        foot={
          <>
            <Button size="row" onClick={cancel}>
              {t("models.form.cancel")}
            </Button>
            {saveSlot}
          </>
        }
      >
        <div className="provider-dialog" onFocus={(event) => (lastFocus.current = event.target)}>
          {lede}
          {adding ? (
            <div className="provider-dialog__field">
              <span className="gw-form__label">{t("models.providers.presetLabel")}</span>
              <div className="gw-preset__picked">
                {fromPreset ? (
                  <AgentIcon
                    id={providerIconId(preset.id, presetHost(preset))}
                    name={preset.name}
                  />
                ) : null}
                <span>
                  {pickedName(preset)}
                  {fromPreset ? (
                    <span className="gw-preset__host">{presetHost(preset)}</span>
                  ) : null}
                </span>
                <span className="gw-preset__change">
                  <Button size="compact" onClick={change}>
                    {t("models.providers.presetChange")}
                  </Button>
                </span>
              </div>
            </div>
          ) : null}
          <div className="provider-dialog__field">
            <label
              className="gw-form__label"
              id={`${fieldId}-name-label`}
              htmlFor={`${fieldId}-name`}
            >
              {t("models.providers.nameLabel")}
            </label>
            <TextField
              id={`${fieldId}-name`}
              labelledBy={`${fieldId}-name-label`}
              value={name}
              spellCheck={false}
              placeholder={fromPreset ? undefined : customNamePlaceholder(baseUrl)}
              onChange={(v) => {
                edited();
                setName(v);
              }}
            />
            {/* 自定义的不再写「会显示在哪」：不复述界面上看得见的东西（走查 2026-10-08） */}
            {taken !== null || fromPreset ? (
              <p className="gw-form__hint" role={taken ? "status" : undefined}>
                {taken ?? t("models.providers.namePresetHint")}
              </p>
            ) : null}
          </div>
          <div className="provider-dialog__field">
            <label
              className="gw-form__label"
              id={`${fieldId}-url-label`}
              htmlFor={`${fieldId}-url`}
            >
              {t("models.form.urlLabel")}
            </label>
            <TextField
              id={`${fieldId}-url`}
              labelledBy={`${fieldId}-url-label`}
              value={baseUrl}
              spellCheck={false}
              autoFocus={!fromPreset && adding}
              placeholder="https://example.com/openai/v1"
              onChange={(v) => {
                edited();
                setBaseUrl(v);
              }}
            />
          </div>
          <div className="provider-dialog__field">
            <label
              className="gw-form__label"
              id={`${fieldId}-key-label`}
              htmlFor={`${fieldId}-key`}
            >
              {t("models.form.keyLabel")}
            </label>
            <TextField
              id={`${fieldId}-key`}
              labelledBy={`${fieldId}-key-label`}
              type="password"
              revealable
              value={key}
              autoFocus={fromPreset}
              autoComplete="off"
              placeholder={row?.key === "set" ? t("models.form.keySaved") : t("models.form.keyNew")}
              onChange={editKey}
              onBlur={() => setKeyChecked(key)}
            />
            {/* 不像密钥：框下就地一句（同名称下的同名那一句），不拉列表，保存禁用并说同一句（禁用照旧实时）。
              这一句粘贴当场出，手打等离开密钥框或停手 0.4 秒，不边打边报（2026-10-08） */}
            {keyShape !== null ? (
              <p className="gw-form__hint" role="status">
                {keyShape}
              </p>
            ) : adding ? (
              <p className="gw-form__hint">
                {inPicker ? t("models.providers.saveHintPicker") : t("models.providers.saveHint")}
              </p>
            ) : null}
          </div>
          {keysUrl !== null && fromPreset ? (
            <div>
              <Button variant="quiet" onClick={() => void openUrl(keysUrl)}>
                {t("models.preset.keys", { name: preset.name })}
              </Button>
            </div>
          ) : null}
          {/* 以后的「高级设置」（请求头、单家代理、并发、价格倍率，默认收起）放在这一行；本次没有内容（#252） */}
          <div className="providers__advanced" data-slot="advanced" />
          {/* 保存失败：满弹窗内容宽、放不下折行（`section`；随内容宽的 row 档一句不折，曾伸出弹窗右沿，走查 2026-10-08），
            出现时滚到看得见的地方——它在滚动层的末尾，列表长时会在下沿外面。原因与上面「拉不到模型列表」那块一样时不出，
            滚到那一块（同一原因只说一处） */}
          {error !== null ? (
            <div ref={errorRef} className="provider-dialog__reveal">
              <NoticePanel
                scope="section"
                message={error.message}
                technical={error.detail}
                onCopy={(text) => copyDetails(text)}
                onClose={() => setError(null)}
              />
            </div>
          ) : null}
        </div>
      </FormDialog>
      {asked
        ? bodyLayer(
            <Confirm
              title={
                adding
                  ? t("models.providers.discardAddTitle")
                  : t("models.providers.discardEditTitle", { name: row.name })
              }
              confirmLabel={t("models.providers.discardLabel")}
              onConfirm={discard}
              cancelLabel={t("models.providers.keepEditing")}
              onCancel={keepEditing}
            >
              {t("models.providers.discardBody")}
            </Confirm>,
          )
        : null}
    </>
  );
}
