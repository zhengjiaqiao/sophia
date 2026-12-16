//! 上次登录的是哪个账号（#687）：「登录 Claude Code」前提示用户先对一下浏览器，登上后比对换没换账号。
//!
//! 来源按先后：内存里最近一次认出的订阅账号 → `.claude.json` 的 `oauthAccount`（登出后通常还在，重启后内存里没有时
//! 用它）→ 没有。邮箱只在内存里给界面显示，不写盘、不进日志（[`LastAccount`] 不实现序列化）。
use super::identity::{Identity, OauthAccount};
use sophia_core::usage::{AccountKey, LastAccount};

/// 由内存里最近一次认出的账号与 `oauthAccount` 定上次的账号。
///
/// 同一个账号认出来的指纹有两种（`identity::parse_auth_status`：`oauthAccount` 对得上时按账号 UUID 算，对不上时
/// 按邮箱算），登录会重写 `oauthAccount`，所以登录前后可能各是一种。为此：
/// - 用内存里那份时，`oauthAccount` 的邮箱和它相同，才把 `oauthAccount` 的两把指纹也算进来——不同就是另一个账号
///   留下的旧记录，不算；
/// - 只有 `oauthAccount` 时，账号 UUID 与邮箱两把都算
pub fn last_account(
    memory: Option<&Identity>,
    oauth: Option<&OauthAccount>,
) -> Option<LastAccount> {
    match memory {
        Some(id) => {
            let mut keys = vec![id.key.clone()];
            if let Some(o) = oauth.filter(|o| same_email(o.email.as_deref(), id.email.as_deref())) {
                keys.extend(oauth_keys(o));
            }
            Some(LastAccount {
                keys,
                email: id.email.clone(),
            })
        }
        None => {
            let o = oauth?;
            let keys = oauth_keys(o);
            (!keys.is_empty()).then(|| LastAccount {
                keys,
                email: o.email.clone(),
            })
        }
    }
}

/// `oauthAccount` 能算出的指纹：组织 + 账号 UUID、组织 + 邮箱；两样都没有时只有组织
fn oauth_keys(o: &OauthAccount) -> Vec<AccountKey> {
    let org = o.org_uuid.as_deref().unwrap_or_default();
    let mut keys: Vec<AccountKey> = [&o.account_uuid, &o.email]
        .into_iter()
        .flatten()
        .map(|user| AccountKey::new(org, Some(user)))
        .collect();
    if keys.is_empty() && o.org_uuid.is_some() {
        keys.push(AccountKey::new(org, None));
    }
    keys
}

fn same_email(a: Option<&str>, b: Option<&str>) -> bool {
    matches!((a, b), (Some(a), Some(b)) if a.eq_ignore_ascii_case(b))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORG: &str = "22222222-2222-2222-2222-222222222222";
    const UUID: &str = "11111111-1111-1111-1111-111111111111";

    fn identity(key: AccountKey, email: &str) -> Identity {
        Identity {
            key,
            email: Some(email.into()),
            since: None,
        }
    }

    fn oauth(email: &str) -> OauthAccount {
        OauthAccount {
            account_uuid: Some(UUID.into()),
            email: Some(email.into()),
            org_uuid: Some(ORG.into()),
        }
    }

    /// 来源的先后：内存 → `oauthAccount` → 没有
    #[test]
    fn memory_first_then_oauth_account_then_none() {
        let mem = identity(AccountKey::new(ORG, Some("u-mem")), "mem@example.com");
        let old = oauth("old@example.com");
        let got = last_account(Some(&mem), Some(&old)).unwrap();
        assert_eq!(got.email.as_deref(), Some("mem@example.com"));
        assert!(got.same_account(&mem.key, None));
        assert!(
            !got.same_account(&AccountKey::new(ORG, Some(UUID)), None),
            "邮箱对不上的 oauthAccount 是另一个账号留下的，不算进来"
        );

        let got = last_account(None, Some(&old)).unwrap();
        assert_eq!(got.email.as_deref(), Some("old@example.com"));
        assert!(got.same_account(&AccountKey::new(ORG, Some(UUID)), None));

        assert_eq!(last_account(None, None), None);
        let empty = OauthAccount::default();
        assert_eq!(last_account(None, Some(&empty)), None, "什么字段都没有");
    }

    /// 登录前 `oauthAccount` 是别的账号留下的旧记录：只留内存那把（按邮箱算的）指纹，不并进旧记录的；
    /// 登录后按账号 UUID 算的同一个账号由「同组织、同邮箱」认出（`LastAccount::same_account`）
    #[test]
    fn stale_record_is_not_merged_and_same_account_is_still_recognized() {
        let by_email = identity(AccountKey::new(ORG, Some("a@example.com")), "a@example.com");
        let stale = OauthAccount {
            account_uuid: Some("uuid-b".into()),
            email: Some("b@example.com".into()),
            org_uuid: Some(ORG.into()),
        };
        let got = last_account(Some(&by_email), Some(&stale)).unwrap();
        assert_eq!(got.keys, vec![by_email.key.clone()]);
        // 登回 a：这次按 UUID 算
        let after = AccountKey::new(ORG, Some(UUID));
        assert!(got.same_account(&after, Some("A@example.com")));
        assert!(!got.same_account(&AccountKey::new(ORG, Some("uuid-b")), Some("b@example.com")));
        // 同一个邮箱、另一个组织：另一个账号
        assert!(!got.same_account(
            &AccountKey::new("other-org", Some(UUID)),
            Some("a@example.com")
        ));
    }

    /// 内存与 `oauthAccount` 是同一个账号时两种指纹都留；只有 `oauthAccount`（重启后）时同样两种都认
    #[test]
    fn same_account_under_either_fingerprint() {
        let by_email = identity(AccountKey::new(ORG, Some("a@example.com")), "a@example.com");
        let now = oauth("A@example.com");
        let got = last_account(Some(&by_email), Some(&now)).unwrap();
        assert!(got.same_account(&AccountKey::new(ORG, Some(UUID)), None));
        let got = last_account(None, Some(&now)).unwrap();
        assert!(got.same_account(&AccountKey::new(ORG, Some("a@example.com")), None));
        assert!(!got.same_account(&AccountKey::new(ORG, Some("b@example.com")), None));
        assert!(!got.same_account(&AccountKey::new("other-org", Some(UUID)), None));
    }
}
