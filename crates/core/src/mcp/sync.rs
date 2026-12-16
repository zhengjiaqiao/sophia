//! 配置文件页按生效范围选自动同步到哪些 agent（#646，照存放位置页 #640 的做法）。
//!
//! - 勾选存在 `Settings.mcp_sync_agents`：域 key → agent（harness id），类型与 Skills 的 `sync_agents` 同一个
//!   （`subscriptions::SyncAgents`）。勾的是 agent，写进哪一处由这里定（`target_of`）：项目里的 Claude Code 有两处，
//!   写本地配置（`~/.claude.json` 里这个项目的那一段，不进 git），不写 `.mcp.json`
//! - 每个配置文件一个开关＝那条规则开着（`McpAutoImportRule.on`），默认关：新出现的配置文件没有规则
//! - 规则的目标＝这个范围勾着的 agent 各自那一处，跳过来源自己那家（Claude Code 两处它都读，互相复制没有意义）；
//!   扫描时由 `follow` 收拾成这个样子，所以规则目标不超出勾选（同 `subscriptions::follow_auto_sync`）
//! - 升级：勾选从规则里记的目标推出来（`initial_picks`，按目标里存的 `domain` / `harness_id` 认，隐藏着的项目与
//!   没显示的 agent 也认得到，不用一次性标记）；没有规则的范围默认勾全部能选的 agent，开关都关着，所以不写任何东西
use super::{
    location_ref, location_unreadable, source_names, upsert_auto_import, McpAutoImportRule,
    McpLocation, McpLocationRef, McpOverview,
};
use crate::subscriptions::{SyncAgent, SyncAgents};
use std::collections::BTreeSet;

const GLOBAL: &str = "global";

/// 这个范围里的一个 agent 写进哪一处：项目里的 Claude Code 写本地配置（带 `selector` 的那一处），
/// 其余 agent 在一个范围里只有一处
pub fn target_of<'a>(
    locations: &'a [McpLocation],
    key: &str,
    harness: &str,
) -> Option<&'a McpLocation> {
    let mut here = locations
        .iter()
        .filter(|l| l.domain == key && l.harness_id == harness);
    let first = here.next()?;
    Some(
        std::iter::once(first)
            .chain(here)
            .find(|l| l.selector.is_some())
            .unwrap_or(first),
    )
}

/// 这个范围「自动同步到」菜单里能选的 agent，各自写进的那一处，按位置的先后：用户级是全部（写进用户主目录，
/// 文件还没有时建出来）；项目里只算那一处的文件已经在的（不替它在仓库里新建配置文件，同 Skills 只算已有 skill
/// 文件夹的那几家）。Claude Code 写的本地配置在 `~/.claude.json` 里，用过 Claude Code 就在
pub fn scope_agents<'a>(locations: &'a [McpLocation], key: &str) -> Vec<&'a McpLocation> {
    let mut seen = BTreeSet::new();
    locations
        .iter()
        .filter(|l| l.domain == key && seen.insert(l.harness_id.as_str()))
        .filter_map(|l| target_of(locations, key, &l.harness_id))
        .filter(|t| key == GLOBAL || t.path.is_file())
        .collect()
}

/// 自动同步此刻往这个范围的哪几处写：勾选的与能选的取交集；还没定过时是默认（能选的全部）。
/// 不含来源自己那家（`except`）
pub fn sync_targets<'a>(
    picks: &SyncAgents,
    locations: &'a [McpLocation],
    key: &str,
    except: &str,
) -> Vec<&'a McpLocation> {
    scope_agents(locations, key)
        .into_iter()
        .filter(|t| t.harness_id != except)
        .filter(|t| picks.get(key).is_none_or(|ids| ids.contains(&t.harness_id)))
        .collect()
}

/// 同步时要跳过的那家：来源与目标同在这个范围，或来源是用户级（agent 在项目里也读用户级配置）时是来源自己那家；
/// 别处订阅来的配置（项目 B 的 `.codex/config.toml` 订阅进项目 A）不跳过——A 的 Codex 并不读 B 的配置
fn own_agent<'a>(source: &'a McpLocationRef, key: &str) -> &'a str {
    if source.domain == key || source.domain == GLOBAL {
        &source.harness_id
    } else {
        ""
    }
}

/// 来源此刻拍得了 baseline：文件在、读得出来。文件不在（切了分支、监视恰在两份文件之间触发）时按空集拍，
/// 它回来后已有的服务全会被当成新出现的写进别家，所以和读不出来一样对待
fn source_snapshot(overview: &McpOverview, source: &McpLocation) -> Option<BTreeSet<String>> {
    (source.path.is_file() && !location_unreadable(overview, &source.id))
        .then(|| source_names(overview, &source.id))
}

/// 一个范围第一次有勾选时取什么：规则里已经有往这个范围写的目标（升级上来的），就是这些目标的 agent（按目标里存的
/// `harness_id` 认，不看这次发现了什么），按位置的先后、没发现的排在后面；一个都没有就是默认：能选的全部
fn initial_picks(locations: &[McpLocation], key: &str, rules: &[McpAutoImportRule]) -> Vec<String> {
    let mut chosen: Vec<String> = Vec::new();
    for t in rules
        .iter()
        .filter(|r| r.on && r.target_domain == key)
        .flat_map(|r| &r.targets)
        .filter(|t| t.domain == key)
    {
        if !chosen.contains(&t.harness_id) {
            chosen.push(t.harness_id.clone());
        }
    }
    if chosen.is_empty() {
        return scope_agents(locations, key)
            .into_iter()
            .map(|t| t.harness_id.clone())
            .collect();
    }
    sort_by_location(&mut chosen, locations, key);
    chosen
}

fn sort_by_location(ids: &mut [String], locations: &[McpLocation], key: &str) {
    let order: Vec<&str> = locations
        .iter()
        .filter(|l| l.domain == key)
        .map(|l| l.harness_id.as_str())
        .collect();
    ids.sort_by_key(|id| order.iter().position(|o| o == id).unwrap_or(usize::MAX));
}

fn domains(locations: &[McpLocation]) -> BTreeSet<&str> {
    locations.iter().map(|l| l.domain.as_str()).collect()
}

/// 这次扫到、还没定过的范围定下勾选并记下（见 `initial_picks`）。之后再新有的 agent 不自动勾上，菜单里出现、不勾。
/// 没有旧规则、这个范围也还没有哪处写了服务（配置文件页这一节还不出现）的不定：项目里 Claude Code 写的本地配置
/// 总能选，早定下就只剩它一家，之后才有的 Codex 配置不在默认里；等第一处有了服务再按那时能选的全部定。
/// 隐藏着的项目再出现时照样先看旧规则。返回是否改动过
pub fn fix_default_picks(
    picks: &mut SyncAgents,
    rules: &[McpAutoImportRule],
    overview: &McpOverview,
) -> bool {
    let mut changed = false;
    for key in domains(&overview.locations) {
        if picks.contains_key(key) {
            continue;
        }
        let ruled = rules.iter().any(|r| r.on && r.target_domain == key);
        let listed = overview.entries.iter().any(|e| {
            overview
                .locations
                .iter()
                .any(|l| l.id == e.source_id && l.domain == key)
        });
        if !ruled && !listed {
            continue;
        }
        let ids = initial_picks(&overview.locations, key, rules);
        if !ids.is_empty() {
            picks.insert(key.to_string(), ids);
            changed = true;
        }
    }
    changed
}

/// 开着的规则的目标跟上这个范围的勾选（每次扫描、改勾选之后）：只收拾这次扫到的范围，隐藏着的项目不动。
///
/// - 拿掉：来源自己那家的（来源在这个范围或用户级时，`own_agent`）；没勾的 agent 的（只是以后不再往它写，已经写进去的、排除名单不动）；勾着、这次也发现了、
///   但它那一处的文件不在了的（回来时重新加、按那一刻拍 baseline，不把它不在期间新出现的补过去）
/// - 换掉：勾着的 agent 原来记的是另一处的（升级前项目里 Claude Code 选的 `.mcp.json`）换成它现在写的那一处（本地配置）。
///   新的那一处加得上（来源文件在、读得出来，拍得了 baseline）才换，加不上先留着旧的
/// - 加上：勾着、能选、规则里还没有的，按此刻来源里的全部名字拍这一处的 baseline，只管从此刻起新出现的；
///   来源文件此刻不在或读不出来时这次不加（`source_snapshot`）
/// - 勾着、这次没发现的 agent（设置里没显示）的目标原样留着，重新显示时接着同步
///
/// 返回是否改动过
pub fn follow(rules: &mut [McpAutoImportRule], picks: &SyncAgents, overview: &McpOverview) -> bool {
    let locations = &overview.locations;
    let mut changed = false;
    for key in domains(locations) {
        let Some(picked) = picks.get(key) else {
            continue;
        };
        for rule in rules.iter_mut().filter(|r| r.on && r.target_domain == key) {
            let own = own_agent(&rule.source, key).to_string();
            let want: Vec<McpLocationRef> = sync_targets(picks, locations, key, &own)
                .into_iter()
                .map(location_ref)
                .collect();
            let source = locations.iter().find(|l| location_ref(l) == rule.source);
            let snapshot = source.and_then(|s| source_snapshot(overview, s));
            let before = rule.targets.clone();
            rule.targets.retain(|t| {
                if t.domain != key {
                    return true;
                }
                if t.harness_id == own || !picked.contains(&t.harness_id) {
                    return false;
                }
                if !locations
                    .iter()
                    .any(|l| l.domain == key && l.harness_id == t.harness_id)
                {
                    return true;
                }
                match want.iter().find(|w| w.harness_id == t.harness_id) {
                    None => false,
                    Some(w) => w == t || snapshot.is_none(),
                }
            });
            if let Some(names) = &snapshot {
                for w in &want {
                    if !rule.targets.contains(w) {
                        rule.target_baselines.insert(w.id.clone(), names.clone());
                        rule.targets.push(w.clone());
                    }
                }
            }
            let targets = &rule.targets;
            rule.target_baselines
                .retain(|id, _| targets.iter().any(|t| &t.id == id));
            changed |= rule.targets != before;
        }
    }
    changed
}

/// 节头「自动同步到」菜单里勾上 / 取消一家，改的是整个范围。勾上：这个范围开着的配置文件都往它写，只管从此刻起
/// 新出现的；取消：只是以后不再往它写，已经写进去的、各配置文件的开 / 关、排除名单都不动。还没定过的范围先按
/// 默认定下再改。来源读不出来的那几行这次加不上，修好后的扫描补上（不让整次勾选失败）
pub fn set_agent(
    picks: &mut SyncAgents,
    rules: &mut [McpAutoImportRule],
    overview: &McpOverview,
    key: &str,
    harness: &str,
    on: bool,
) -> Result<(), String> {
    let locations = &overview.locations;
    if !locations.iter().any(|l| l.domain == key) {
        return Err(crate::t!("mcp.source.locationGoneRefresh"));
    }
    if on
        && !scope_agents(locations, key)
            .iter()
            .any(|t| t.harness_id == harness)
    {
        return Err(crate::t!("sources.error.agentGone"));
    }
    let now = picks
        .entry(key.to_string())
        .or_insert_with(|| initial_picks(locations, key, rules));
    if on {
        if !now.iter().any(|id| id == harness) {
            now.push(harness.to_string());
        }
        sort_by_location(now, locations, key);
    } else {
        now.retain(|id| id != harness);
    }
    follow(rules, picks, overview);
    Ok(())
}

/// 配置文件页一行的开关。打开：建规则，目标是这个范围勾着的 agent（跳过来源自己那家，见 `own_agent`），按此刻来源里的
/// 全部名字拍 baseline，只管以后新出现的（一家都没勾时也记着开，勾上之后就往它写）；来源文件此刻不在就不开。
/// 还没定过勾选的范围先按默认定下。关掉：删掉规则，再开重拍。来源不在这个范围里的（订阅的别处配置）允许跨域写
pub fn set_source(
    rules: &mut Vec<McpAutoImportRule>,
    picks: &mut SyncAgents,
    overview: &McpOverview,
    key: &str,
    source_id: &str,
    on: bool,
) -> Result<(), String> {
    let locations = &overview.locations;
    if !locations.iter().any(|l| l.domain == key) {
        return Err(crate::t!("mcp.source.locationGoneRefresh"));
    }
    if !on {
        rules.retain(|r| r.source.id != source_id || r.target_domain != key);
        return Ok(());
    }
    let source = locations
        .iter()
        .find(|l| l.id == source_id)
        .ok_or_else(|| crate::t!("mcp.source.configGoneRefresh"))?;
    // 文件不在：拍不了 baseline（拍成空集，它回来后已有的全算新出现的）
    if !source.path.is_file() {
        return Err(crate::t!("mcp.source.configGoneRefresh"));
    }
    // 还没定过勾选的范围先按默认定下（同 `set_agent`）：不然之后从这条规则推，勾选就成了「全部减自家」
    if !picks.contains_key(key) {
        let ids = initial_picks(locations, key, rules);
        if !ids.is_empty() {
            picks.insert(key.to_string(), ids);
        }
    }
    let own = own_agent(&location_ref(source), key).to_string();
    let targets = sync_targets(picks, locations, key, &own)
        .into_iter()
        .map(location_ref)
        .collect();
    upsert_auto_import(
        rules,
        overview,
        source,
        key.to_string(),
        targets,
        source.domain != key,
    )
}

/// 「自动同步到」菜单：这个范围能选的 agent，按位置的先后，各自勾没勾。名字取位置名里 agent 那一段
pub fn agents(picks: &SyncAgents, locations: &[McpLocation], key: &str) -> Vec<SyncAgent> {
    let on: Vec<String> = sync_targets(picks, locations, key, "")
        .into_iter()
        .map(|t| t.harness_id.clone())
        .collect();
    scope_agents(locations, key)
        .into_iter()
        .map(|t| SyncAgent {
            id: t.harness_id.clone(),
            label: t.label.split(" · ").next().unwrap_or(&t.label).to_string(),
            on: on.contains(&t.harness_id),
            local: key != GLOBAL && t.selector.is_some(),
        })
        .collect()
}

#[cfg(test)]
mod tests;
