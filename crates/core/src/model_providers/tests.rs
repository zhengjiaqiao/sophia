//! 名单在内存里的改动：只看对外行为（模型全部可选、名字怎么定、同名拒绝、重拉保留手填……）
use super::*;
use serde_json::json;

fn models(ids: &[&str]) -> Vec<Model> {
    ids.iter().map(|id| Model::from(*id)).collect()
}

fn new(name: &str, url: &str, fetched: &[&str]) -> NewProvider {
    NewProvider {
        name: name.into(),
        base_url: url.into(),
        api_base: format!("{url}/"),
        protocol: "chat".into(),
        fetched: models(fetched),
        ..NewProvider::default()
    }
}

fn listed_ids(list: &ModelProviders, id: &str) -> Vec<String> {
    list.provider(id)
        .unwrap()
        .models
        .iter()
        .map(|m| m.model.id.clone())
        .collect()
}

/// 加一家：获取到的对话模型全部进列表（没有「启用」这一步），预设与接口基址记下
#[test]
fn adding_lists_every_chat_model_and_keeps_the_connection() {
    let mut list = ModelProviders::default();
    let added = list
        .add(NewProvider {
            preset: Some("kimi".into()),
            ..new(
                "Kimi",
                "https://api.moonshot.cn/v1",
                &[
                    "moonshot-v1-8k",
                    "kimi-k2.6",
                    "kimi-for-coding",
                    "text-embedding-v1",
                ],
            )
        })
        .unwrap();
    assert_eq!(
        added,
        Added {
            id: "kimi".into(),
            name: "Kimi".into(),
            total: 3,
        }
    );
    assert_eq!(
        listed_ids(&list, "kimi"),
        ["moonshot-v1-8k", "kimi-k2.6", "kimi-for-coding"]
    );
    let provider = list.provider("kimi").unwrap();
    assert_eq!(provider.preset.as_deref(), Some("kimi"));
    assert_eq!(
        provider.api_base.as_deref(),
        Some("https://api.moonshot.cn/v1")
    );
}

/// 保存不等模型列表：一个模型也没拿到照样能加，之后由获取并入
#[test]
fn a_provider_can_be_added_before_its_models_are_fetched() {
    let mut list = ModelProviders::default();
    let added = list
        .add(NewProvider {
            name: "Kimi".into(),
            base_url: "https://api.moonshot.cn/v1".into(),
            protocol: "chat".into(),
            ..NewProvider::default()
        })
        .unwrap();
    assert_eq!(added.total, 0);
    assert!(list.provider(&added.id).unwrap().api_base.is_none());
    list.merge_fetched(
        &added.id,
        models(&["k1", "k2"]),
        "https://api.moonshot.cn/v1",
    )
    .unwrap();
    assert_eq!(listed_ids(&list, &added.id), ["k1", "k2"]);
}

/// 非对话模型不进列表（总数里也不算），接口给的重复与空 id 去掉
#[test]
fn non_chat_models_never_enter_the_list() {
    let mut list = ModelProviders::default();
    let added = list
        .add(new(
            "relay",
            "https://relay.example.com/v1",
            &["gpt-x", "whisper-1", "gpt-image-1", "gpt-x", " ", "glm-5.2"],
        ))
        .unwrap();
    assert_eq!(added.total, 2);
    assert_eq!(listed_ids(&list, &added.id), ["gpt-x", "glm-5.2"]);
}

/// 名称：不填取地址主体；预设名可改；两家同名（不分大小写、去空白）不让加
#[test]
fn names_default_to_the_address_subject_and_must_be_unique() {
    let mut list = ModelProviders::default();
    let relay = list
        .add(new("", "https://relay.example.com/v1", &["a"]))
        .unwrap();
    assert_eq!(relay.name, "relay");
    let kimi = list
        .add(new("Kimi", "https://api.moonshot.cn/v1", &["k"]))
        .unwrap();
    // 同一家加第二份要换个名字
    assert_eq!(
        list.add(new(" kimi ", "https://api.moonshot.cn/v1", &["k"])),
        Err(ProviderError::NameTaken("Kimi".into()))
    );
    let second = list
        .add(new("Kimi 公司", "https://api.moonshot.cn/v1", &["k"]))
        .unwrap();
    assert_ne!(second.id, kimi.id, "id 不撞");
    assert_eq!(list.providers.len(), 3);
    // 改名撞上别家拒绝；改成自己的名字（换大小写）可以
    assert_eq!(
        list.edit(&relay.id, Some("KIMI"), "https://relay.example.com/v1"),
        Err(ProviderError::NameTaken("Kimi".into()))
    );
    assert_eq!(
        list.edit(&kimi.id, Some("KIMI"), "https://api.moonshot.cn/v1"),
        Ok(false)
    );
    assert_eq!(list.provider(&kimi.id).unwrap().name, "KIMI");
}

/// 改地址：旧地址的接口基址与连不上的结论作废；不改地址不动它们
#[test]
fn changing_the_address_drops_what_was_learned_from_the_old_one() {
    let mut list = ModelProviders::default();
    let a = list.add(new("A", "https://a.example/v1", &["m"])).unwrap();
    list.record_unreachable(&a.id, UnreachableReason::Timeout, Some("detail".into()))
        .unwrap();
    assert_eq!(list.edit(&a.id, None, "https://a.example/v1"), Ok(false));
    assert!(list.provider(&a.id).unwrap().unreachable.is_some());
    assert_eq!(list.edit(&a.id, Some(""), "https://b.example/v1"), Ok(true));
    let p = list.provider(&a.id).unwrap();
    assert_eq!((p.name.as_str(), p.api_base.as_deref()), ("A", None));
    assert!(p.unreachable.is_none() && p.unreachable_detail.is_none());
}

/// 重拉：新出现的进来；手填的、有 agent 选着的这次没返回也留着；别的没返回的去掉；非对话模型照样不进来
#[test]
fn refetching_keeps_typed_and_picked_models_and_drops_the_vanished() {
    let mut list = ModelProviders::default();
    let a = list
        .add(new("A", "https://a.example/v1", &["m1", "m2", "m3"]))
        .unwrap();
    list.provider_mut(&a.id)
        .unwrap()
        .models
        .push(ProviderModel {
            model: Model {
                id: "custom-x".into(),
                manual: true,
                ..Model::default()
            },
            ..ProviderModel::default()
        });
    list.pick("codex", &ModelRef::new(&a.id, "m3"), true)
        .unwrap();
    let changed = list
        .merge_fetched(
            &a.id,
            models(&["m2", "m4", "tts-1"]),
            "https://a.example/api",
        )
        .unwrap();
    assert!(changed, "接口基址变了");
    assert_eq!(listed_ids(&list, &a.id), ["m2", "m4", "m3", "custom-x"]);
}

/// 再获取时「支持思考强度」以新列表为准：这次说了就是 true，这次没说就回到 false；手填的不勾
#[test]
fn refetching_takes_reasoning_from_the_new_list() {
    let mut list = ModelProviders::default();
    let a = list
        .add(new("A", "https://a.example/v1", &["m1", "m2"]))
        .unwrap();
    list.add_manual(&a.id, "typed").unwrap();
    let flagged = |id: &str, reasoning: bool| Model {
        reasoning,
        ..Model::from(id)
    };
    list.merge_fetched(
        &a.id,
        vec![flagged("m1", true), flagged("m2", false)],
        "https://a.example/v1",
    )
    .unwrap();
    let reasoning_of = |list: &ModelProviders, id: &str| {
        list.provider(&a.id)
            .unwrap()
            .models
            .iter()
            .find(|m| m.model.id == id)
            .unwrap()
            .model
            .reasoning
    };
    assert!(reasoning_of(&list, "m1"));
    assert!(!reasoning_of(&list, "m2"));
    assert!(!reasoning_of(&list, "typed"), "手填的不勾");
    // 下一次列表翻过来了
    list.merge_fetched(
        &a.id,
        vec![flagged("m1", false), flagged("m2", true)],
        "https://a.example/v1",
    )
    .unwrap();
    assert!(!reasoning_of(&list, "m1"));
    assert!(reasoning_of(&list, "m2"));
    assert!(!reasoning_of(&list, "typed"));
}

/// #367：模型记录里认不出的成员（以后版本加的字段）读到什么写回什么，与 `Model` 自己的字段并存（两个 flatten 嵌套）；
/// 再获取同一个模型时跟着旧记录留下，列表里没有的模型连同它的成员一起去掉
#[test]
fn unknown_members_of_a_model_survive_roundtrip_and_refetch() {
    let text = json!({
        "providers": [{
            "id": "a", "name": "A", "baseUrl": "https://a.example/v1",
            "apiBase": "https://a.example/v1", "protocol": "chat",
            "models": [
                {"id": "m1", "contextWindow": 8, "reasoning": true, "futureFlag": {"x": [1, 2]}, "tier": "pro"},
                {"id": "gone", "futureFlag": 1}
            ]
        }]
    });
    let mut list: ModelProviders = serde_json::from_value(text.clone()).unwrap();
    let m1 = &list.provider("a").unwrap().models[0];
    assert_eq!(
        (m1.model.context_window, m1.model.reasoning),
        (Some(8), true)
    );
    assert_eq!(
        m1.extra.len(),
        2,
        "只有认不出的两个进 extra：{:?}",
        m1.extra
    );
    assert_eq!(serde_json::to_value(&list).unwrap(), text);

    // 已删功能的旧字段读时丢掉，不算「以后版本的字段」
    let old: ProviderModel =
        serde_json::from_value(json!({"id": "x", "enabled": {"seq": 1}, "vision": true, "n": 1}))
            .unwrap();
    assert_eq!(
        serde_json::to_value(&old).unwrap(),
        json!({"id": "x", "n": 1})
    );

    list.merge_fetched("a", models(&["m1", "m3"]), "https://a.example/v1")
        .unwrap();
    let after = serde_json::to_value(&list).unwrap();
    let kept = &after["providers"][0]["models"];
    assert_eq!(kept[0]["futureFlag"], json!({"x": [1, 2]}));
    assert_eq!(kept[0]["tier"], "pro");
    assert_eq!(
        kept[0]["reasoning"],
        json!(null),
        "reasoning 以新列表为准：这次没说就没有"
    );
    assert_eq!(kept.as_array().unwrap().len(), 2);
    assert_eq!(kept[1]["id"], "m3");
}

/// 名字里带向量、重排、语音、画图这些片段的不算对话模型
#[test]
fn non_chat_models_are_recognised_by_name() {
    for id in [
        "text-embedding-3-large",
        "bge-reranker-v2",
        "gpt-4o-mini-tts",
        "whisper-1",
        "gpt-4o-transcribe",
        "omni-moderation-latest",
        "dall-e-3",
        "gpt-image-1",
        "gpt-4o-audio-preview",
        "gpt-realtime",
        "sora-2",
        "Qwen-Image-Edit",
    ] {
        assert!(!is_chat_model(id), "{id} 不是对话模型");
    }
    for id in [
        "kimi-k2.6",
        "deepseek-v4",
        "gpt-5.5-codex",
        "claude-sonnet-5",
        "glm-5.2",
    ] {
        assert!(is_chat_model(id), "{id} 是对话模型");
    }
}

#[test]
fn removing_hands_back_the_provider() {
    let mut list = ModelProviders::default();
    let a = list.add(new("A", "https://a.example/v1", &["m"])).unwrap();
    assert_eq!(list.remove(&a.id).unwrap().name, "A");
    assert!(list.providers.is_empty());
    assert_eq!(list.remove(&a.id), Err(ProviderError::Unknown(a.id)));
}

/// 谁在用：按 agent 的「已选」数（#259 给已选；这里只管口径）
#[test]
fn agents_using_counts_agents_that_picked_a_model_of_the_provider() {
    let kimi = ModelRef {
        provider: "kimi".into(),
        model: "kimi-k2.6".into(),
    };
    let ds = ModelRef {
        provider: "deepseek".into(),
        model: "deepseek-v4".into(),
    };
    let codex = vec![kimi.clone(), ds.clone()];
    let claude = vec![ds.clone()];
    let workbuddy = vec![kimi.clone()];
    let picks = [
        ("codex", codex.as_slice()),
        ("claude", claude.as_slice()),
        ("workbuddy", workbuddy.as_slice()),
    ];
    assert_eq!(agents_using("kimi", picks), ["codex", "workbuddy"]);
    assert_eq!(agents_using("deepseek", picks), ["codex", "claude"]);
    assert!(agents_using("relay", picks).is_empty());
}

/// 落盘的形状：小驼峰，没有任何「启用」字段
#[test]
fn serializes_in_camel_case_without_any_enabled_state() {
    let mut list = ModelProviders::default();
    list.add(new("A", "https://a.example/v1", &["m1", "m2"]))
        .unwrap();
    let value = serde_json::to_value(&list).unwrap();
    assert_eq!(
        value,
        json!({
            "providers": [{
                "id": "a", "name": "A", "baseUrl": "https://a.example/v1",
                "apiBase": "https://a.example/v1", "protocol": "chat",
                "models": [
                    {"id": "m1"},
                    {"id": "m2"}
                ]
            }]
        })
    );
    let back: ModelProviders = serde_json::from_value(value).unwrap();
    assert_eq!(back, list);
}

/// 迁移：旧版 settings.json 里的「启用」名单（`enableSeq`、`defaultRule`、模型上的 `enabled`）读时忽略、不报错；
/// 各 agent 的「已选」照旧，存回去就不再写出启用字段
#[test]
fn old_enabled_state_is_ignored_and_picks_stay() {
    let old = json!({
        "providers": [{
            "id": "a", "name": "A", "baseUrl": "https://a.example/v1", "protocol": "chat",
            "models": [
                {"id": "m1", "enabled": {"by": "default", "seq": 1}},
                {"id": "m2"}
            ],
            "defaultRule": "recommended"
        }],
        "enableSeq": 1,
        "picks": {"codex": {"picked": [{"provider": "a", "model": "m1"}]}}
    });
    let list: ModelProviders = serde_json::from_value(old).unwrap();
    assert_eq!(
        listed_ids(&list, "a"),
        ["m1", "m2"],
        "没启用过的 m2 也在，都能选"
    );
    assert_eq!(list.picked("codex"), [ModelRef::new("a", "m1")]);
    assert!(list.pickable("codex", &ModelRef::new("a", "m2")));
    let text = serde_json::to_string(&list).unwrap();
    assert!(
        !text.contains("enable") && !text.contains("defaultRule"),
        "{text}"
    );
}

/// 接管 agents-manager 带来的那一家：新加时名称撞了加序号；勾着的选进 Codex；同一地址再接管换掉模型列表
#[test]
fn adopting_a_taken_over_gateway_picks_what_was_selected() {
    let mut list = ModelProviders::default();
    list.add(new("wecode", "https://other.example/v1", &["x"]))
        .unwrap();
    let brought = vec![(Model::from("glm-5"), true), (Model::from("kimi"), false)];
    let target = list.adopt_target("wecode", "https://gw.example/v1");
    let id = list.adopt(
        "codex",
        "wecode",
        "https://gw.example/v1",
        Some("https://gw.example/v1/api".into()),
        "responses",
        brought,
    );
    assert_eq!(id, target);
    assert_eq!(id, "wecode-2");
    let adopted = list.provider(&id).unwrap();
    assert_eq!(adopted.name, "wecode 2");
    assert_eq!(adopted.protocol(), "responses");
    assert_eq!(listed_ids(&list, &id), ["glm-5", "kimi"]);
    assert_eq!(list.picked("codex"), [ModelRef::new(&id, "glm-5")]);

    let again = list.adopt(
        "codex",
        "wecode",
        "https://gw.example/v1",
        None,
        "chat",
        vec![(Model::from("kimi"), true)],
    );
    assert_eq!(again, id, "同一地址：还是那一家");
    assert_eq!(list.providers.len(), 2);
    assert_eq!(list.picked("codex"), [ModelRef::new(&id, "kimi")]);
}
