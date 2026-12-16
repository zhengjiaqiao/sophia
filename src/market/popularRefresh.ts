import { t } from "../i18n.ts";
import type { SkillList } from "../types.ts";
import { errorText } from "./discoverView.ts";

export const POPULAR_CHECK_MS = 10 * 60 * 1000;

/// 列表数据：首屏那份带 `popular`（过期了要后台更新），搜索结果没有
type ListData = { popular?: { refreshNeeded: boolean } | null };

/// 读不到时的两句（skill 与 MCP 各说各的）
export interface LoadErrors {
  list: string;
  update: string;
}

const SKILL_ERRORS = (): LoadErrors => ({
  list: t("market.error.skillList"),
  update: t("market.error.popularUpdate"),
});

export interface SkillLoadState<D = SkillList> {
  query: string;
  data: D | null;
  error: string | null;
  loading: boolean;
  /// 用户按了刷新、正在等：刷新键原位换成刻度 + 一句。后台定时 / 过期刷新不置它
  /// （DESIGN-components「后台例行读取不显示任何忙碌」）
  refreshing: boolean;
}

/// 首屏（榜单）与搜索共用一个读取器：skill 与 MCP（#695）都用它，`errors` 换成各自的两句
export function createSkillLoader<D extends object = SkillList>(
  popular: (refresh?: boolean, force?: boolean) => Promise<D>,
  search: (query: string) => Promise<D>,
  publish: (state: SkillLoadState<D>) => void,
  initial?: SkillLoadState<D>,
  errors: () => LoadErrors = SKILL_ERRORS,
) {
  let generation = 0;
  let activeQuery = "";
  let disposed = false;
  /// 有一次刷新在路上（后台或手动）：合并并发，不重复发
  let inFlight = false;
  let state: SkillLoadState<D> = initial ?? {
    query: "",
    data: null,
    error: null,
    loading: true,
    refreshing: false,
  };
  const emit = (patch: Partial<SkillLoadState<D>>) => {
    state = { ...state, ...patch };
    if (!disposed) publish(state);
  };
  const current = (id: number) => !disposed && id === generation;
  const invalidate = () => {
    generation++;
  };
  const refresh = (force = false) => {
    if (disposed || activeQuery !== "" || state.loading) return;
    // 后台那次还在路上时按了刷新：不另发，跟着那一次一起等（它回来时收起忙碌）
    if (inFlight) {
      if (force && !state.refreshing) emit({ refreshing: true });
      return;
    }
    const id = generation;
    inFlight = true;
    // 用户按的刷新：错误留着到结果回来再清（同 `load` 的 keepError）
    if (force) emit({ refreshing: true });
    popular(true, force).then(
      (data) => {
        inFlight = false;
        if (current(id)) emit({ query: "", data, refreshing: false, error: null });
      },
      (error: unknown) => {
        inFlight = false;
        if (current(id))
          emit({
            refreshing: false,
            error: errorText(error, errors().update),
          });
      },
    );
  };
  /// `keepError`：用户按 `再试一次` 重读——错误留着到结果回来再清，灰面板不卸掉、焦点留在键上
  const load = (query: string, keepError = false) => {
    if (disposed) return;
    activeQuery = query;
    const id = ++generation;
    emit({ loading: true, refreshing: false, error: keepError ? state.error : null });
    (query === "" ? popular() : search(query)).then(
      (data) => {
        if (!current(id)) return;
        emit({ query, data, loading: false, error: null });
        if (query === "" && (data as ListData).popular?.refreshNeeded) refresh();
      },
      (error: unknown) => {
        if (current(id))
          emit({
            query,
            data: query === "" && state.query === "" ? state.data : null,
            loading: false,
            error: errorText(error, errors().list),
          });
      },
    );
  };
  return {
    load,
    refresh,
    invalidate,
    dispose: () => {
      disposed = true;
      invalidate();
    },
  };
}
