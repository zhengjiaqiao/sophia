//! 全局模型提供商页的命令（#252，ADR 0003）：加一家、改、获取模型、删。
//! 名单与密钥的读写在 `sophia_core::model_providers::book`；联网（获取模型）用 `sophia_gateway::runtime`，
//! 都放在拿锁之外。
//!
//! #259 起各 agent 从这份名单里选模型。提供商只管连接（2026-10-08，spec models-rework R1）：获取到的对话模型
//! 全部可选，这里不选进任何 agent；保存（加、改了地址或密钥）先用这份地址与密钥获取一次模型列表：密钥被拒不存，
//! 别的原因拿不到照样存、原因记在那一行上，拿到了当场并入（2026-10-08 真机：错的密钥也存成功了）；
//! 删一家、改地址、获取后接口基址变了，开着的 agent 照新名单重写（`App::models_changed`）。
//! 那一步会写 Codex、Claude 的配置，所以在 `config_lock` 里做；只动名单的那一步不取它。
//! 加、改、删成功之后还告诉用量（`usage::providers_changed`，#325）：编程套餐的额度按提供商显示。
use crate::gateway::blocking;
use crate::AppState;
use sophia_core::codex_models::catalog::Model;
use sophia_core::model_providers::book::Book;
use sophia_core::model_providers::view::{self, ProviderRow};
use sophia_core::model_providers::{Added, NewProvider, Provider, ProviderError};
use sophia_core::provider_presets::ProviderPreset;
use sophia_gateway::app::{clean_base_url, AppError};
use sophia_gateway::runtime::{self, FetchFailure};

fn book() -> Result<Book, AppError> {
    let dir = crate::runtime_store_dir().map_err(|e| AppError::new("internal", e))?;
    Ok(Book::new(&dir))
}

fn app_error(e: ProviderError) -> AppError {
    AppError::new(e.code(), e.to_string())
}

/// 名单的增、改、删成功之后告诉用量（#325）：重读认得出编程套餐的提供商，删掉的从用量里一起清掉。
/// 读写设置文件，放到阻塞线程上；不等它做完，用量跟不跟得上不影响这一步的结果
fn notify_usage(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || crate::usage::providers_changed(&app));
}

/// 当前的名单，按页面要的样子（每一行带上选了它的 agent）
fn current() -> Result<Vec<ProviderRow>, AppError> {
    let book = book()?;
    let list = book.load().map_err(app_error)?;
    let picks = list.all_picks();
    Ok(view::rows(&list, |id| book.key(id), &picks))
}

fn provider(id: &str) -> Result<(Provider, String), AppError> {
    let book = book()?;
    let found = book
        .load()
        .map_err(app_error)?
        .provider(id)
        .cloned()
        .ok_or_else(|| app_error(ProviderError::Unknown(id.to_owned())))?;
    let key = book
        .key(id)
        .map_err(|e| AppError::new("invalid", e.to_string()))?
        .ok_or_else(|| AppError::new("invalid", sophia_core::t!("models.app.noKey")))?;
    Ok((found, key))
}

/// 名称撞了就在联网之前拦下（存的时候还会再查一遍）
fn ensure_name_free(name: &str, except: Option<&str>) -> Result<(), AppError> {
    let list = book()?.load().map_err(app_error)?;
    match list.name_taken(name, except) {
        Some(taken) => Err(app_error(ProviderError::NameTaken(taken.name.clone()))),
        None => Ok(()),
    }
}

/// 名单变了之后让开着的 agent 跟上（删一家、改地址、获取后换了接口基址）；没跟上的只记日志
async fn follow(state: &tauri::State<'_, AppState>) {
    let Some(app) = state.gateway.clone() else {
        return;
    };
    let _guard = state.config_lock.lock().await;
    match blocking(move || Ok(app.models_changed())).await {
        Ok(warnings) => {
            for warning in warnings {
                log::warn!("名单变了之后跟上：{warning}");
            }
        }
        Err(e) => log::warn!("名单变了之后跟上失败：{e}"),
    }
}

#[tauri::command]
pub async fn providers_list() -> Result<Vec<ProviderRow>, String> {
    blocking(current).await
}

/// 加一家之后：结论（名称、id）与新的名单；`fetched`＝保存时拿到了模型列表（`added.total` 是获取到的个数）
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddedState {
    added: Added,
    providers: Vec<ProviderRow>,
    fetched: bool,
}

type Fetched = Result<(Vec<Model>, String), FetchFailure>;

/// 保存前用这份地址与密钥获取一次模型列表：密钥被拒（`auth`）是确定的结论，报回 `[auth] 原因`、什么都不存；
/// 别的结果交给 [`settle`] 在存下之后并入或记下原因
async fn fetch_for_save(base_url: &str, key: &str) -> Result<Fetched, String> {
    match runtime::fetch_models_detailed(base_url, key).await {
        Err(failure) if failure.error.code == "auth" => {
            log::info!("保存模型提供商（{base_url}）前获取模型：密钥被拒，不存");
            Err(failure.error.to_string())
        }
        other => Ok(other),
    }
}

/// 获取失败：记日志、计数，原因记在那一行上（没联网就失败时没有原因可记）
async fn record_failure(id: String, base_url: &str, failure: &FetchFailure) -> Result<(), String> {
    log::warn!(
        "拉模型提供商 {id}（{base_url}）的模型失败：{}",
        failure.error
    );
    sophia_core::report::count_error_code(failure.error.code);
    if let Some(reason) = failure.unreachable.clone() {
        let detail = failure.error.detail.clone();
        blocking(move || {
            book()?
                .record_unreachable(&id, reason, detail)
                .map_err(app_error)
        })
        .await?;
    }
    Ok(())
}

/// 存下之后把保存前那一次获取的结果并进去：拿到了并入列表（返回 true），没拿到记下原因
async fn settle(id: String, base_url: &str, fetched: Fetched) -> Result<bool, String> {
    match fetched {
        Ok((models, api_base)) => {
            blocking(move || {
                book()?
                    .merge_fetched(&id, models, &api_base)
                    .map_err(app_error)
            })
            .await?;
            Ok(true)
        }
        Err(failure) => {
            record_failure(id, base_url, &failure).await?;
            Ok(false)
        }
    }
}

fn preset_of(preset: Option<&str>) -> Option<ProviderPreset> {
    preset
        .filter(|p| !p.trim().is_empty())
        .and_then(sophia_core::provider_presets::find)
}

/// 预设给的协议（`chat` / `responses`）；手填地址的是 `chat`
fn preset_protocol(found: Option<&ProviderPreset>) -> String {
    found
        .and_then(|p| p.openai.as_ref())
        .and_then(|e| e.protocol.clone())
        .unwrap_or_else(|| "chat".to_owned())
}

/// 加一家：选预设只填密钥（名称预设填好可改），自定义的另填名称和地址。名称为空取地址主体；同名拒绝。
/// 存之前获取一次模型列表（[`fetch_for_save`]）：密钥被拒不存；别的原因拿不到照样存（那一行说原因）。
/// 新的一家不选进任何 agent（没有 agent 在用，不用跟上）
#[tauri::command]
pub async fn providers_add(
    app: tauri::AppHandle,
    name: String,
    base_url: String,
    key: String,
    preset: Option<String>,
) -> Result<AddedState, String> {
    let cleaned = clean_base_url(&base_url).map_err(|e| e.to_string())?;
    let key = key.trim().to_owned();
    let check = name.clone();
    blocking(move || ensure_name_free(&check, None)).await?;
    let found = preset_of(preset.as_deref());
    let new = NewProvider {
        name,
        base_url: cleaned,
        protocol: preset_protocol(found.as_ref()),
        preset: found.as_ref().map(|p| p.id.clone()),
        ..NewProvider::default()
    };
    let base = new.base_url.clone();
    let fetched = fetch_for_save(&base, &key).await?;
    let mut added = blocking(move || book()?.add(new, &key).map_err(app_error)).await?;
    let fetched = settle(added.id.clone(), &base, fetched).await?;
    notify_usage(&app);
    let providers = blocking(current).await?;
    if let Some(row) = providers.iter().find(|r| r.id == added.id) {
        added.total = row.total;
    }
    Ok(AddedState {
        added,
        providers,
        fetched,
    })
}

/// 改名称、地址；`key` 不空时一并换密钥（换密钥会清掉「密钥无效」）。改了地址或密钥，存之前用新的地址与密钥
/// 获取一次模型列表（[`fetch_for_save`]）：密钥被拒不存；别的原因拿不到照样存（那一行说原因）。
/// 改完开着的 agent 照新地址跟上
#[tauri::command]
pub async fn providers_edit(
    app: tauri::AppHandle,
    id: String,
    name: String,
    base_url: String,
    key: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ProviderRow>, String> {
    let cleaned = clean_base_url(&base_url).map_err(|e| e.to_string())?;
    let (check, except) = (name.clone(), id.clone());
    blocking(move || ensure_name_free(&check, Some(&except))).await?;
    let key = key.map(|k| k.trim().to_owned()).filter(|k| !k.is_empty());
    let target = id.clone();
    let stored = blocking(move || provider(&target)).await.ok();
    let base_changed = stored
        .as_ref()
        .map(|(p, _)| p.base_url != cleaned)
        .unwrap_or(true);
    // 用来获取的密钥：这次填的，没填用存着的；都没有（存着的读不出）就不获取，照旧存
    let probe_key = key.clone().or_else(|| stored.map(|(_, k)| k));
    let fetched = match probe_key {
        Some(k) if key.is_some() || base_changed => Some(fetch_for_save(&cleaned, &k).await?),
        _ => None,
    };
    let (target, base) = (id.clone(), cleaned.clone());
    blocking(move || {
        book()?
            .edit(&id, Some(&name), &cleaned, key.as_deref())
            .map_err(app_error)
    })
    .await?;
    if let Some(fetched) = fetched {
        settle(target, &base, fetched).await?;
    }
    notify_usage(&app);
    follow(&state).await;
    blocking(current).await
}

/// 获取这一家的模型列表（保存后与「再试一次」都走它）；拉不到时把原因记在那一行上，再报错。接口基址变了，开着的 agent 跟上
#[tauri::command]
pub async fn providers_refetch(
    id: String,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ProviderRow>, String> {
    let target = id.clone();
    let (found, key) = blocking(move || provider(&target)).await?;
    match runtime::fetch_models_detailed(&found.base_url, &key).await {
        Ok((models, api_base)) => {
            blocking(move || {
                book()?
                    .merge_fetched(&id, models, &api_base)
                    .map_err(app_error)
            })
            .await?;
            follow(&state).await;
            blocking(current).await
        }
        Err(failure) => {
            record_failure(id, &found.base_url, &failure).await?;
            Err(failure.error.to_string())
        }
    }
}

/// 删掉一家，连同它的密钥（删了回不来，确认由界面负责）。它从各家「已选」里拿掉，开着的跟上
#[tauri::command]
pub async fn providers_remove(
    app: tauri::AppHandle,
    id: String,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ProviderRow>, String> {
    blocking(move || book()?.remove(&id).map(|_| ()).map_err(app_error)).await?;
    notify_usage(&app);
    follow(&state).await;
    blocking(current).await
}
