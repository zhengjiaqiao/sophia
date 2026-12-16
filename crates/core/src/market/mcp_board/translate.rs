//! 目录条目（GitHub MCP Registry / 官方 MCP Registry 的 `server` 对象，同一套 schema）→ 安装页用的定义与要填的项。
//! 原在 `src-tauri/src/market.rs`，#695 挪来 core：每日数据任务与客户端共用，按真实数据测。
//!
//! 选装法（#695 改过的通用规则）：
//! 1. 有不要求填值的远程地址（没有必填的头、地址里没有变量）：远程优先，各家 agent 都直接连得上；
//! 2. 否则包优先（npm → pypi → oci，本机跑）；
//! 3. 再否则用要填值的远程地址。
//!
//! 要填的项：`{var}` 嵌在固定文字里的，必填跟着 Registry 的 `isRequired`（变量自己的、没有就看所在那一项的）；
//! 地址里的变量一律必填（没填地址就不成立）。`Authorization` 头没给值时按 `Bearer ${…}` 写，用户只填令牌。
//! 修正表（`McpOverride`，随快照发）按全名整份换掉装法，不改名字、说明与排序。

use super::super::{
    link, LocalText, McpCatalogEntry, McpDefinitionInput, McpFieldKind, McpFieldSpec, McpTransport,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// 一条翻译好的目录条目：条目 + 目录里的全名（唯一）+ 源码仓库（介绍页取 README）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistryHit {
    pub id: String,
    pub entry: McpCatalogEntry,
    #[serde(default)]
    pub repository: Option<String>,
}

/// 装法修正（#695 第 5 条）：Registry 写得装不对的，按全名整份换掉装法。界面上看不见它。
/// `definition` 的 `name` 不看（用条目自己的服务名）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpOverride {
    pub definition: McpDefinitionInput,
    #[serde(default)]
    pub fields: Vec<McpFieldSpec>,
    /// 首次使用要在浏览器里登录（远程 OAuth）
    #[serde(default)]
    pub sign_in: bool,
    /// 为什么要修正（给维护的人看，不进界面）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
}
/// `{name}` 模板（Registry 的写法）换成 `${name}`（定义里占位的写法），已是 `${…}` 的不动。
/// 返回换好的文本与里面的变量名（按先后）
pub(crate) fn convert_template(text: &str) -> (String, Vec<String>) {
    let mut out = String::with_capacity(text.len() + 4);
    let mut vars = Vec::new();
    let mut rest = text;
    while let Some(open) = rest.find('{') {
        let (before, after) = rest.split_at(open);
        out.push_str(before);
        let body = &after[1..];
        let close = body.find('}');
        let ok_name = |name: &str| {
            !name.is_empty()
                && name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
        };
        match close {
            Some(len) if ok_name(&body[..len]) => {
                let name = &body[..len];
                if !out.ends_with('$') {
                    out.push('$');
                }
                out.push('{');
                out.push_str(name);
                out.push('}');
                if !vars.iter().any(|v| v == name) {
                    vars.push(name.to_string());
                }
                rest = &body[len + 1..];
            }
            _ => {
                out.push('{');
                rest = body;
            }
        }
    }
    out.push_str(rest);
    (out, vars)
}

fn looks_secret(name: &str) -> bool {
    let n = name.to_lowercase();
    ["key", "token", "secret", "password", "auth", "credential"]
        .iter()
        .any(|w| n.contains(w))
}

fn flag(v: &Value, key: &str) -> Option<bool> {
    v.get(key).and_then(Value::as_bool)
}

fn text_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// 收集「要填的」：同名只记一次（先到的为准）
struct Fields(Vec<McpFieldSpec>);

impl Fields {
    fn add(
        &mut self,
        key: &str,
        kind: McpFieldKind,
        required: bool,
        secret: bool,
        desc: Option<&str>,
    ) {
        if self.0.iter().any(|f| f.key == key) {
            return;
        }
        self.0.push(McpFieldSpec {
            key: key.to_string(),
            kind,
            required,
            secret,
            description: desc.map(str::to_string),
            label: None,
            help: None,
        });
    }

    /// Registry 的一个输入（`KeyValueInput` / `Input`）→ 定义里的值。
    /// - 有 `value`：把里面的 `{var}` 换成占位，每个变量成一项（`variables` 里有说明就用它的）。
    ///   整个值就是一个变量（`{api_key}`）：必填跟着 `isRequired`（变量自己的，没写看这一项的），选填没填时
    ///   整项不写（`define` 的规则）；嵌在固定文字里的（`Bearer {token}`）一律必填：`define` 写不出半句
    /// - 没 `value`：整个值就是 `${名字}`，必填、密钥照 Registry 写的。必填的 `Authorization` 头写成
    ///   `Bearer ${名字}`，用户只填令牌（#695）
    fn value_of(&mut self, input: &Value, key: &str, kind: McpFieldKind) -> String {
        let secret = flag(input, "isSecret").unwrap_or(false);
        let desc = text_of(input, "description");
        match text_of(input, "value") {
            Some(value) => {
                let (converted, vars) = convert_template(value);
                let bare = vars.len() == 1 && converted == format!("${{{}}}", vars[0]);
                for var in vars {
                    let spec = input.get("variables").and_then(|v| v.get(&var));
                    let var_secret = spec.and_then(|s| flag(s, "isSecret")).unwrap_or(secret)
                        || looks_secret(&var);
                    let var_desc = spec.and_then(|s| text_of(s, "description")).or(desc);
                    let required = !bare
                        || spec
                            .and_then(|s| flag(s, "isRequired"))
                            .or_else(|| flag(input, "isRequired"))
                            .unwrap_or(false);
                    self.add(&var, kind, required, var_secret, var_desc);
                }
                converted
            }
            None => {
                let required = flag(input, "isRequired").unwrap_or(false);
                self.add(key, kind, required, secret || looks_secret(key), desc);
                // 选填的不加前缀：没填时整项不写（`define` 写不出半句 `Bearer `）
                if required
                    && kind == McpFieldKind::Header
                    && key.eq_ignore_ascii_case("authorization")
                {
                    return format!("Bearer ${{{key}}}");
                }
                format!("${{{key}}}")
            }
        }
    }

    /// 包参数（`PositionalArgument` / `NamedArgument`）→ 命令行里的几段
    fn args_of(&mut self, list: Option<&Value>) -> Vec<String> {
        let mut out = Vec::new();
        for arg in list.and_then(Value::as_array).into_iter().flatten() {
            let named = arg.get("type").and_then(Value::as_str) == Some("named");
            let name = text_of(arg, "name");
            let hint = text_of(arg, "valueHint").or(name).unwrap_or("VALUE");
            let key: String = hint
                .trim_start_matches('-')
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() {
                        c.to_ascii_uppercase()
                    } else {
                        '_'
                    }
                })
                .collect();
            let has_value = arg.get("value").is_some();
            let required = flag(arg, "isRequired").unwrap_or(false);
            if named {
                let Some(name) = name else { continue };
                if !has_value && !required {
                    // 没值又选填：多半是个开关，不加
                    continue;
                }
                out.push(name.to_string());
                if has_value || text_of(arg, "valueHint").is_some() || required {
                    out.push(self.value_of(arg, &key, McpFieldKind::Arg));
                }
            } else if has_value || required {
                out.push(self.value_of(arg, &key, McpFieldKind::Arg));
            }
        }
        out
    }
}

/// `io.github.brave/…` → `brave`；`ai.smithery/…` → `smithery.ai`；其余反向域名倒过来
pub fn publisher_of(full_name: &str) -> String {
    let namespace = full_name.split('/').next().unwrap_or(full_name);
    if let Some(user) = namespace.strip_prefix("io.github.") {
        return user.to_string();
    }
    namespace.split('.').rev().collect::<Vec<_>>().join(".")
}

/// 配置里的服务名：全名 `/` 之后那段；太泛的（`mcp`、`server`）前面加上发布方
pub fn server_name(full_name: &str) -> String {
    let slug = full_name.rsplit('/').next().unwrap_or(full_name);
    if matches!(slug, "mcp" | "server" | "mcp-server") {
        let publisher = publisher_of(full_name).replace('.', "-");
        return format!("{publisher}-{slug}");
    }
    slug.to_string()
}

/// 一个包 → stdio 定义。只收 npm / pypi / oci，传输是 stdio（缺省也当 stdio）
fn package_definition(
    name: &str,
    pkg: &Value,
    fields: &mut Fields,
) -> Option<(McpDefinitionInput, String)> {
    let kind = pkg.get("registryType").and_then(Value::as_str)?;
    let transport = pkg
        .get("transport")
        .and_then(|t| t.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("stdio");
    if transport != "stdio" {
        return None;
    }
    let identifier = text_of(pkg, "identifier")?;
    let mut env = BTreeMap::new();
    for var in pkg
        .get("environmentVariables")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(key) = text_of(var, "name") else {
            continue;
        };
        let value = fields.value_of(var, key, McpFieldKind::Env);
        env.insert(key.to_string(), value);
    }
    let runtime = fields.args_of(pkg.get("runtimeArguments"));
    let package = fields.args_of(pkg.get("packageArguments"));
    let (command, homepage, mut args) = match kind {
        "npm" => {
            // 有的条目自己在 runtimeArguments 里写了 `-y`：不重复加
            let mut args = runtime;
            if !args.iter().any(|a| a == "-y" || a == "--yes") {
                args.insert(0, "-y".to_string());
            }
            (
                "npx",
                format!("https://www.npmjs.com/package/{identifier}"),
                args,
            )
        }
        "pypi" => (
            "uvx",
            format!("https://pypi.org/project/{identifier}/"),
            runtime,
        ),
        "oci" => {
            let mut args: Vec<String> = ["run", "-i", "--rm"].map(String::from).to_vec();
            args.extend(runtime);
            // 环境变量按名字传进容器，值由 agent 的 env 给
            for key in env.keys() {
                if !args.windows(2).any(|w| w[0] == "-e" && &w[1] == key) {
                    args.push("-e".into());
                    args.push(key.clone());
                }
            }
            ("docker", String::new(), args)
        }
        _ => return None,
    };
    args.push(identifier.to_string());
    args.extend(package);
    Some((
        McpDefinitionInput {
            name: name.to_string(),
            transport: McpTransport::Stdio,
            command: Some(command.to_string()),
            args,
            env,
            url: None,
            headers: BTreeMap::new(),
            extra: BTreeMap::new(),
            dialect: None,
        },
        homepage,
    ))
}

/// 一个远程地址 → http / sse 定义
fn remote_definition(
    name: &str,
    remote: &Value,
    fields: &mut Fields,
) -> Option<McpDefinitionInput> {
    let transport = match remote.get("type").and_then(Value::as_str)? {
        "streamable-http" | "http" => McpTransport::Http,
        "sse" => McpTransport::Sse,
        _ => return None,
    };
    let raw_url = text_of(remote, "url")?;
    if !raw_url.starts_with("https://") && !raw_url.starts_with("http://") {
        return None;
    }
    let (url, vars) = convert_template(raw_url);
    for var in vars {
        let spec = remote.get("variables").and_then(|v| v.get(&var));
        let secret = spec.and_then(|s| flag(s, "isSecret")).unwrap_or(false);
        let desc = spec.and_then(|s| text_of(s, "description"));
        fields.add(&var, McpFieldKind::Arg, true, secret, desc);
    }
    let mut headers = BTreeMap::new();
    for h in remote
        .get("headers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(key) = text_of(h, "name") else {
            continue;
        };
        let value = fields.value_of(h, key, McpFieldKind::Header);
        headers.insert(key.to_string(), value);
    }
    Some(McpDefinitionInput {
        name: name.to_string(),
        transport,
        command: None,
        args: Vec::new(),
        env: BTreeMap::new(),
        url: Some(url),
        headers,
        extra: BTreeMap::new(),
        dialect: None,
    })
}

/// 选中的装法：定义、要填的项、包页（没有官网 / 仓库时当离开键）
type Chosen = (McpDefinitionInput, Fields, Option<String>);

fn remotes_of(server: &Value) -> impl Iterator<Item = &Value> {
    server
        .get("remotes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
}

/// 按模块头的三条规则选装法
fn choose(name: &str, server: &Value) -> Option<Chosen> {
    // 1. 不要求填值的远程：同一条里 streamable-http 先于 sse
    let open_remote = |want: McpTransport| {
        remotes_of(server).find_map(|remote| {
            let mut fields = Fields(Vec::new());
            let def = remote_definition(name, remote, &mut fields)?;
            (def.transport == want && !fields.0.iter().any(|f| f.required))
                .then_some((def, fields, None))
        })
    };
    if let Some(chosen) = open_remote(McpTransport::Http).or_else(|| open_remote(McpTransport::Sse))
    {
        return Some(chosen);
    }
    // 2. 包：npm → pypi → oci
    let packages: Vec<&Value> = server
        .get("packages")
        .and_then(Value::as_array)
        .map(|a| a.iter().collect())
        .unwrap_or_default();
    for kind in ["npm", "pypi", "oci"] {
        for pkg in packages
            .iter()
            .filter(|p| p.get("registryType").and_then(Value::as_str) == Some(kind))
        {
            let mut fields = Fields(Vec::new());
            if let Some((def, homepage)) = package_definition(name, pkg, &mut fields) {
                return Some((def, fields, Some(homepage).filter(|h| !h.is_empty())));
            }
        }
    }
    // 3. 要填值的远程
    remotes_of(server).find_map(|remote| {
        let mut fields = Fields(Vec::new());
        remote_definition(name, remote, &mut fields).map(|def| (def, fields, None))
    })
}

/// 目录里的一个 `server` 对象 → 条目。没有能用的包或远程地址（也没有修正）的为 None。
/// `fix` 是修正表里这个全名的那一条：有就整份用它的装法
pub fn translate(server: &Value, fix: Option<&McpOverride>) -> Option<RegistryHit> {
    let full_name = text_of(server, "name")?;
    let name = server_name(full_name);
    let (definition, fields, package_page, sign_in) = match fix {
        Some(fix) => {
            let mut definition = fix.definition.clone();
            definition.name = name.clone();
            (definition, fix.fields.clone(), None, fix.sign_in)
        }
        None => {
            let (definition, fields, page) = choose(&name, server)?;
            (definition, fields.0, page, false)
        }
    };
    let repo_url = server
        .get("repository")
        .and_then(|r| text_of(r, "url"))
        .filter(|u| link::parse(u).is_ok());
    let repository = repo_url.map(|url| {
        match server
            .get("repository")
            .and_then(|r| text_of(r, "subfolder"))
            .map(|s| s.trim_matches('/'))
            .filter(|s| !s.is_empty())
        {
            Some(sub) => format!("{}/tree/HEAD/{sub}", url.trim_end_matches('/')),
            None => url.to_string(),
        }
    });
    let homepage = text_of(server, "websiteUrl")
        .map(str::to_string)
        .or_else(|| repo_url.map(str::to_string))
        .or(package_page);
    let description = text_of(server, "description")
        .or_else(|| text_of(server, "title"))
        .unwrap_or_default()
        .to_string();
    Some(RegistryHit {
        id: full_name.to_string(),
        entry: McpCatalogEntry {
            name,
            publisher: publisher_of(full_name),
            description: LocalText::Plain(description),
            definition,
            fields,
            homepage,
            source: "registry".into(),
            sign_in,
        },
        repository,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn hit(server: Value) -> RegistryHit {
        translate(&server, None).expect("translates")
    }

    #[test]
    fn unsupported_packages_and_local_http_are_skipped() {
        let crate_only = json!({"name": "io.github.rusty/crate-only", "description": "x",
            "packages": [{"registryType": "cargo", "identifier": "crate-only", "transport": {"type": "stdio"}}]});
        assert!(translate(&crate_only, None).is_none());
        let local_http = json!({"name": "io.github.acme/local-http", "description": "x",
            "packages": [{"registryType": "npm", "identifier": "local-http",
              "transport": {"type": "streamable-http", "url": "http://localhost:3000"}}]});
        assert!(translate(&local_http, None).is_none());
    }

    #[test]
    fn required_remote_headers_become_placeholders() {
        let h = hit(
            json!({"name": "ai.smithery/brave", "description": "Brave via Smithery",
            "repository": {"url": "https://github.com/brave/brave-search-mcp-server", "source": "github"},
            "remotes": [{"type": "streamable-http", "url": "https://server.smithery.ai/brave/mcp",
              "headers": [{"name": "Authorization", "value": "Bearer {smithery_api_key}",
                "description": "Bearer token", "isRequired": true, "isSecret": true}]}]}),
        );
        let e = &h.entry;
        assert_eq!(
            (e.name.as_str(), e.publisher.as_str()),
            ("brave", "smithery.ai")
        );
        assert_eq!(e.definition.transport, McpTransport::Http);
        assert_eq!(
            e.definition.headers["Authorization"],
            "Bearer ${smithery_api_key}"
        );
        // 嵌在固定文字里的变量一律必填；密钥照 Registry
        assert_eq!(
            e.fields,
            [McpFieldSpec {
                key: "smithery_api_key".into(),
                kind: McpFieldKind::Header,
                required: true,
                secret: true,
                description: Some("Bearer token".into()),
                label: None,
                help: None,
            }]
        );
        assert_eq!(
            h.repository.as_deref(),
            Some("https://github.com/brave/brave-search-mcp-server")
        );
    }

    /// 有不要求填值的远程时远程优先（#695）；远程要填值时包优先
    #[test]
    fn open_remote_wins_over_package_and_package_wins_over_keyed_remote() {
        let open = hit(
            json!({"name": "io.github.upstash/context7", "description": "docs",
            "packages": [{"registryType": "npm", "identifier": "@upstash/context7-mcp", "transport": {"type": "stdio"}}],
            "remotes": [{"type": "sse", "url": "https://mcp.context7.com/sse"},
                        {"type": "streamable-http", "url": "https://mcp.context7.com/mcp",
                         "headers": [{"name": "CONTEXT7_API_KEY", "isRequired": false, "isSecret": true}]}]}),
        );
        assert_eq!(open.entry.definition.transport, McpTransport::Http);
        assert_eq!(
            open.entry.definition.url.as_deref(),
            Some("https://mcp.context7.com/mcp")
        );
        assert_eq!(
            open.entry.definition.headers["CONTEXT7_API_KEY"],
            "${CONTEXT7_API_KEY}"
        );
        assert!(!open.entry.fields[0].required);

        let keyed = hit(
            json!({"name": "io.github.brave/brave-search-mcp-server", "description": "Brave",
            "repository": {"url": "https://github.com/brave/brave-search-mcp-server", "subfolder": "packages/server"},
            "packages": [{"registryType": "npm", "identifier": "@brave/brave-search-mcp-server", "transport": {"type": "stdio"},
              "environmentVariables": [
                {"name": "BRAVE_API_KEY", "description": "API key", "isRequired": true, "isSecret": true},
                {"name": "BRAVE_MODE", "description": "Mode", "default": "web"}]}],
            "remotes": [{"type": "streamable-http", "url": "https://brave.example/mcp",
              "headers": [{"name": "Authorization", "isRequired": true, "isSecret": true}]}]}),
        );
        let d = &keyed.entry.definition;
        assert_eq!(d.command.as_deref(), Some("npx"));
        assert_eq!(d.args, ["-y", "@brave/brave-search-mcp-server"]);
        let summary: Vec<_> = keyed
            .entry
            .fields
            .iter()
            .map(|f| (f.key.as_str(), f.kind, f.required, f.secret))
            .collect();
        assert_eq!(
            summary,
            [
                ("BRAVE_API_KEY", McpFieldKind::Env, true, true),
                ("BRAVE_MODE", McpFieldKind::Env, false, false),
            ]
        );
        assert_eq!(
            keyed.repository.as_deref(),
            Some("https://github.com/brave/brave-search-mcp-server/tree/HEAD/packages/server")
        );
        // 每个要填的项在定义里都有占位
        let text = serde_json::to_string(d).unwrap();
        for f in &keyed.entry.fields {
            assert!(text.contains(&format!("${{{}}}", f.key)), "{}", f.key);
        }
    }

    /// 必填的 `Authorization` 头没给值：`Bearer ${…}`，用户只填令牌（#695）；选填的不加前缀
    #[test]
    fn authorization_without_value_gets_bearer_template() {
        let required = hit(json!({"name": "com.example/remote", "description": "x",
            "remotes": [{"type": "streamable-http", "url": "https://example.com/mcp",
              "headers": [{"name": "Authorization", "isRequired": true, "isSecret": true}]}]}));
        assert_eq!(
            required.entry.definition.headers["Authorization"],
            "Bearer ${Authorization}"
        );
        assert!(required.entry.fields[0].required && required.entry.fields[0].secret);

        let optional = hit(json!({"name": "com.example/remote", "description": "x",
            "remotes": [{"type": "streamable-http", "url": "https://example.com/mcp",
              "headers": [{"name": "Authorization", "isSecret": true}]}]}));
        assert_eq!(
            optional.entry.definition.headers["Authorization"],
            "${Authorization}"
        );
    }

    /// 整个值就是一个 `{var}`：必填跟着 `isRequired`（#695）；嵌在文字里的仍必填
    #[test]
    fn whole_value_variables_follow_is_required() {
        let h = hit(
            json!({"name": "io.github.chroma-core/chroma-mcp", "description": "x",
            "packages": [{"registryType": "pypi", "identifier": "chroma-mcp", "transport": {"type": "stdio"},
              "environmentVariables": [
                {"name": "CHROMA_TENANT", "value": "{chroma_tenant}", "variables": {"chroma_tenant": {}}},
                {"name": "ES_URL", "value": "{es_url}", "variables": {"es_url": {"isRequired": true}}},
                {"name": "TOKEN_LINE", "value": "token={tok}"}]}]}),
        );
        let req: Vec<_> = h
            .entry
            .fields
            .iter()
            .map(|f| (f.key.as_str(), f.required))
            .collect();
        assert_eq!(
            req,
            [("chroma_tenant", false), ("es_url", true), ("tok", true)]
        );
    }

    #[test]
    fn pypi_oci_and_url_variables() {
        let py = hit(json!({"name": "com.example/mcp", "description": "Python one", "websiteUrl": "https://example.com",
            "packages": [{"registryType": "pypi", "identifier": "example-mcp", "transport": {"type": "stdio"},
              "packageArguments": [
                {"type": "positional", "valueHint": "root_dir", "isRequired": true},
                {"type": "named", "name": "--port", "value": "8080"},
                {"type": "named", "name": "--verbose"}]}]}))
        .entry;
        // 太泛的名字前面加发布方
        assert_eq!(py.name, "example-com-mcp");
        assert_eq!(py.publisher, "example.com");
        assert_eq!(py.definition.command.as_deref(), Some("uvx"));
        assert_eq!(
            py.definition.args,
            ["example-mcp", "${ROOT_DIR}", "--port", "8080"]
        );
        assert_eq!(py.homepage.as_deref(), Some("https://example.com"));
        assert_eq!(py.fields.len(), 1);
        assert_eq!(py.fields[0].kind, McpFieldKind::Arg);

        let oci = hit(json!({"name": "io.github.acme/dockerized", "description": "Container",
            "packages": [{"registryType": "oci", "identifier": "docker.io/acme/mcp:1.0", "transport": {"type": "stdio"},
              "environmentVariables": [{"name": "ACME_TOKEN", "isRequired": true, "isSecret": true}]}]}))
        .entry;
        assert_eq!(oci.definition.command.as_deref(), Some("docker"));
        assert_eq!(
            oci.definition.args,
            [
                "run",
                "-i",
                "--rm",
                "-e",
                "ACME_TOKEN",
                "docker.io/acme/mcp:1.0"
            ]
        );
        assert!(oci.fields[0].secret && oci.fields[0].required);

        let tenant = hit(
            json!({"name": "io.github.acme/tenant", "description": "Remote with url var",
            "remotes": [{"type": "streamable-http", "url": "https://{tenant}.acme.dev/mcp",
              "variables": {"tenant": {"description": "Your tenant"}}}]}),
        )
        .entry;
        assert_eq!(
            tenant.definition.url.as_deref(),
            Some("https://${tenant}.acme.dev/mcp")
        );
        // 地址里的变量一律必填
        assert!(tenant.fields[0].required);
    }

    #[test]
    fn override_replaces_the_install_but_keeps_name_and_description() {
        let fix: McpOverride = serde_json::from_value(json!({
            "definition": {"name": "whatever", "transport": "http", "url": "https://api.githubcopilot.com/mcp/",
              "headers": {"Authorization": "Bearer ${GITHUB_TOKEN}"}},
            "fields": [{"key": "GITHUB_TOKEN", "kind": "header", "required": true, "secret": true}],
            "signIn": false}))
        .unwrap();
        let h = translate(
            &json!({"name": "io.github.github/github-mcp-server", "description": "GitHub",
              "packages": [{"registryType": "oci", "identifier": "ghcr.io/github/github-mcp-server", "transport": {"type": "stdio"}}]}),
            Some(&fix),
        )
        .unwrap();
        assert_eq!(h.entry.name, "github-mcp-server");
        assert_eq!(h.entry.definition.name, "github-mcp-server");
        assert_eq!(h.entry.definition.transport, McpTransport::Http);
        assert_eq!(h.entry.description, LocalText::Plain("GitHub".into()));
    }

    #[test]
    fn templates_convert_to_placeholders() {
        assert_eq!(
            convert_template("Bearer {api_key}"),
            ("Bearer ${api_key}".to_string(), vec!["api_key".to_string()])
        );
        assert_eq!(
            convert_template("${ALREADY} and {a}{b}{a}"),
            (
                "${ALREADY} and ${a}${b}${a}".to_string(),
                vec!["ALREADY".to_string(), "a".to_string(), "b".to_string()]
            )
        );
        assert_eq!(
            convert_template(r#"{"json": 1} {}"#),
            (r#"{"json": 1} {}"#.to_string(), vec![])
        );
    }

    #[test]
    fn publishers_and_names() {
        assert_eq!(publisher_of("io.github.brave/x"), "brave");
        assert_eq!(publisher_of("ai.smithery/x"), "smithery.ai");
        assert_eq!(publisher_of("com.example.api/x"), "api.example.com");
        assert_eq!(server_name("io.github.brave/brave-search"), "brave-search");
        assert_eq!(server_name("io.github.acme/server"), "acme-server");
    }
}
