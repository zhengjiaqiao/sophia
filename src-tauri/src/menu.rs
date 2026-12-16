//! 原生应用菜单（DESIGN「应用菜单」，裁决 D15）：`Sophia` `文件` `编辑` `显示` `窗口` 五个菜单。
//!
//! 每一项都是界面上已有入口的另一条路，不新增能力。菜单只管「按了哪一项」：自定义项一律把
//! 项的 id 原样作为 `menu-command` 事件发给主窗口，前端按 id 路由（`src/shell/menuCommands.ts`）；
//! 剪切 / 拷贝 / 粘贴与隐藏、窗口这些系统标准项用预置项，由系统直接处理。
//! 「退出 Sophia」（⌘Q）例外：预置的退出项走 AppKit `terminate:`，拦不住、来不及确认，所以是自定义项，
//! 按下后让主窗口走退出流程（`quit-requested`，spec 2026-10-03-gateway-in-app 设计 §2）。它不发 `menu-command`
//!
//! 「显示」里的目的地项由目的地表生成（`src/shell/destinations.json`，与前端同一个文件，
//! spec 2026-09-26-object-first-navigation R2）：命令名 `dest-<id>`，快捷键写在表里、不按先后推算。
//! 加一个目的地不用改这里。
//!
//! 做不了的项灰着、不隐藏：`撤销`（没有可撤销的操作）、`筛选` 与 `切换项目…`（不在 SKILLS / MCP）、
//! `返回`（不在添加来源页）由前端按界面状态调 `set_menu_state` 开关。
//!
//! 只在 macOS 上装：别的系统上菜单栏会画进窗口里，那不是这个设计。
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use serde::Deserialize;
use std::sync::{Mutex, MutexGuard};
use tauri::menu::{
    Menu, MenuEvent, MenuItem, MenuItemBuilder, PredefinedMenuItem, Submenu, SubmenuBuilder,
};
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// 发给前端的事件名；载荷是项的 id（字符串）
pub const EVENT: &str = "menu-command";

/// 自定义项：id、名字、快捷键。id 就是发给前端的命令名，前端 `MENU_COMMANDS` 与它一一对应
pub struct Item {
    pub id: &'static str,
    /// 取名字：运行时按当前语言取（const 里调不了 `t!`）
    pub text: fn() -> String,
    pub accelerator: Option<&'static str>,
}

const fn item(id: &'static str, text: fn() -> String, accelerator: Option<&'static str>) -> Item {
    Item {
        id,
        text,
        accelerator,
    }
}

pub const ABOUT: Item = item("about", || sophia_core::t!("shell.menu.about"), None);
pub const CHECK_UPDATE: Item = item(
    "check-update",
    || sophia_core::t!("shell.menu.checkUpdate"),
    None,
);
pub const SETTINGS: Item = item(
    "settings",
    || sophia_core::t!("shell.menu.settings"),
    Some("CmdOrCtrl+,"),
);
/// 「从链接安装…」「从配置安装…」：`我的` 页面头同名的键（#624），不给快捷键
pub const INSTALL_LINK: Item = item(
    "install-link",
    || sophia_core::t!("shell.menu.installLink"),
    None,
);
pub const INSTALL_CONFIG: Item = item(
    "install-config",
    || sophia_core::t!("shell.menu.installConfig"),
    None,
);
pub const ADD_SOURCE: Item = item(
    "add-source",
    || sophia_core::t!("shell.menu.addSource"),
    None,
);
/// 「添加项目…」：直接弹系统文件夹选择器（同设置「生效范围」的 `+ 项目`），不换页
pub const ADD_PROJECT: Item = item(
    "add-project",
    || sophia_core::t!("shell.menu.addProject"),
    None,
);
pub const SWITCH_PROJECT: Item = item(
    "switch-project",
    || sophia_core::t!("shell.menu.switchProject"),
    Some("CmdOrCtrl+P"),
);
pub const UNDO: Item = item(
    "undo",
    || sophia_core::t!("shell.menu.undo"),
    Some("CmdOrCtrl+Z"),
);
pub const SELECT_ALL: Item = item(
    "select-all",
    || sophia_core::t!("shell.menu.selectAll"),
    Some("CmdOrCtrl+A"),
);
pub const FILTER: Item = item(
    "filter",
    || sophia_core::t!("shell.menu.filter"),
    Some("CmdOrCtrl+F"),
);
pub const BACK: Item = item(
    "back",
    || sophia_core::t!("shell.menu.back"),
    Some("CmdOrCtrl+["),
);

/// 「退出 Sophia」：不在 `ITEMS` 里（不发 `menu-command`），`on_event` 单独接住
pub const QUIT: Item = item(
    "quit",
    || sophia_core::t!("shell.menu.quit"),
    Some("CmdOrCtrl+Q"),
);

/// 全部自定义项：收到菜单事件时只认这张表里的 id（右键菜单等别处的项不转发）
pub const ITEMS: [&Item; 12] = [
    &ABOUT,
    &CHECK_UPDATE,
    &SETTINGS,
    &INSTALL_LINK,
    &INSTALL_CONFIG,
    &ADD_SOURCE,
    &ADD_PROJECT,
    &SWITCH_PROJECT,
    &UNDO,
    &SELECT_ALL,
    &FILTER,
    &BACK,
];

/// 侧栏的一个目的地：与前端 `src/shell/destinations.ts` 读同一个 JSON
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Destination {
    pub id: String,
    /// 侧栏上的字的文案键（`shell.dest.*`）：`Skills` `MCP` `模型`，侧栏与菜单都原样显示
    pub label_key: String,
    /// 快捷键（`CmdOrCtrl+N`），按 id 写死，不随先后变
    pub shortcut: String,
    /// 页面头有没有范围滑槽（前端用；菜单不用）
    pub scoped: bool,
}

const DESTINATIONS_JSON: &str = include_str!("../../src/shell/destinations.json");

/// 目的地表；文件是随代码一起提交的常量，读不出来就是构建错误，测试里钉住
pub fn destinations() -> Vec<Destination> {
    serde_json::from_str(DESTINATIONS_JSON).expect("src/shell/destinations.json 格式不对")
}

/// 一个目的地的菜单项：命令 `dest-<id>`，名字＝侧栏上显示的字（原样，`Skills` `MCP` `模型`），
/// 快捷键取表里的——与前端 `destinationMenuItems` 同一条规则（DESIGN「应用菜单」：名字与界面上同一个命令同名）
pub fn dest_item(d: &Destination) -> (String, String, String) {
    (
        format!("dest-{}", d.id),
        sophia_core::i18n::t(&d.label_key, &[]),
        d.shortcut.clone(),
    )
}

/// 菜单事件的 id 是不是应用菜单的自定义项；是就返回要发给前端的命令名
pub fn command_for(id: &str) -> Option<String> {
    if let Some(i) = ITEMS.iter().find(|i| i.id == id) {
        return Some(i.id.to_string());
    }
    let dest = id.strip_prefix("dest-")?;
    destinations()
        .iter()
        .any(|d| d.id == dest)
        .then(|| id.to_string())
}

/// 前端报上来的界面状态：这几项灰不灰
#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MenuState {
    /// 有可撤销的操作（或输入框聚焦、可以撤销文字）
    pub undo: bool,
    /// 在 SKILLS / MCP
    pub filter: bool,
    /// 在添加来源页
    pub back: bool,
    /// 在 SKILLS / MCP（有项目筛选片的页）
    #[serde(default)]
    pub switch_project: bool,
}

/// 启用状态跟着界面走的几项，建菜单时留下句柄（放进 `MenuSlot`）
pub struct MenuHandles<R: Runtime> {
    undo: MenuItem<R>,
    filter: MenuItem<R>,
    back: MenuItem<R>,
    switch_project: MenuItem<R>,
    window: Submenu<R>,
}

/// 菜单句柄与最近一次界面状态。换语言时整套菜单重建（`rebuild`），句柄跟着换成新菜单的，
/// 再把最近的状态套回去——所以句柄放在 `Mutex` 里，第一次建菜单时交给 app 管理，之后只换里面的值
pub struct MenuSlot<R: Runtime> {
    handles: Mutex<Option<MenuHandles<R>>>,
    state: Mutex<MenuState>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn install<R: Runtime>(app: &AppHandle<R>, handles: MenuHandles<R>) {
    match app.try_state::<MenuSlot<R>>() {
        Some(slot) => *lock(&slot.handles) = Some(handles),
        None => {
            app.manage(MenuSlot {
                handles: Mutex::new(Some(handles)),
                state: Mutex::new(MenuState::default()),
            });
        }
    }
}

fn custom<R: Runtime>(app: &AppHandle<R>, i: &Item) -> tauri::Result<MenuItem<R>> {
    let mut b = MenuItemBuilder::with_id(i.id, (i.text)());
    if let Some(acc) = i.accelerator {
        b = b.accelerator(acc);
    }
    b.build(app)
}

/// 建整套菜单，并把要跟着界面开关的项交给 app 管理。这几项起始都是灰的：
/// 前端第一次报状态之前，哪一项都还做不了
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let undo = custom(app, &UNDO)?;
    let filter = custom(app, &FILTER)?;
    let back = custom(app, &BACK)?;
    let switch_project = custom(app, &SWITCH_PROJECT)?;
    for it in [&undo, &filter, &back, &switch_project] {
        it.set_enabled(false)?;
    }

    let sophia = SubmenuBuilder::new(app, "Sophia")
        .item(&custom(app, &ABOUT)?)
        .item(&custom(app, &CHECK_UPDATE)?)
        .separator()
        .item(&custom(app, &SETTINGS)?)
        .separator()
        .item(&PredefinedMenuItem::hide(
            app,
            Some(&sophia_core::t!("shell.menu.hide")),
        )?)
        .item(&PredefinedMenuItem::hide_others(
            app,
            Some(&sophia_core::t!("shell.menu.hideOthers")),
        )?)
        .item(&PredefinedMenuItem::show_all(
            app,
            Some(&sophia_core::t!("shell.menu.showAll")),
        )?)
        .separator()
        .item(&custom(app, &QUIT)?)
        .build()?;
    let file = SubmenuBuilder::new(app, sophia_core::t!("shell.menu.file"))
        .item(&custom(app, &INSTALL_LINK)?)
        .item(&custom(app, &INSTALL_CONFIG)?)
        .item(&custom(app, &ADD_SOURCE)?)
        .item(&custom(app, &ADD_PROJECT)?)
        .separator()
        .item(&PredefinedMenuItem::close_window(
            app,
            Some(&sophia_core::t!("shell.menu.closeWindow")),
        )?)
        .build()?;
    let edit = SubmenuBuilder::new(app, sophia_core::t!("shell.menu.edit"))
        .item(&undo)
        .separator()
        .item(&PredefinedMenuItem::cut(
            app,
            Some(&sophia_core::t!("shell.menu.cut")),
        )?)
        .item(&PredefinedMenuItem::copy(
            app,
            Some(&sophia_core::t!("shell.menu.copy")),
        )?)
        .item(&PredefinedMenuItem::paste(
            app,
            Some(&sophia_core::t!("shell.menu.paste")),
        )?)
        .item(&custom(app, &SELECT_ALL)?)
        .separator()
        .item(&filter)
        .build()?;
    let mut view = SubmenuBuilder::new(app, sophia_core::t!("shell.menu.view"));
    for d in destinations() {
        let (id, text, accelerator) = dest_item(&d);
        view = view.item(
            &MenuItemBuilder::with_id(id, text)
                .accelerator(accelerator)
                .build(app)?,
        );
    }
    let view = view.separator().item(&switch_project).item(&back).build()?;
    let window = SubmenuBuilder::new(app, sophia_core::t!("shell.menu.window"))
        .item(&PredefinedMenuItem::minimize(
            app,
            Some(&sophia_core::t!("shell.menu.minimize")),
        )?)
        .item(&PredefinedMenuItem::maximize(
            app,
            Some(&sophia_core::t!("shell.menu.zoom")),
        )?)
        .separator()
        .item(&PredefinedMenuItem::bring_all_to_front(
            app,
            Some(&sophia_core::t!("shell.menu.bringAllToFront")),
        )?)
        .build()?;
    // 不做「帮助」菜单：没有帮助内容，空菜单是噪音
    let menu = Menu::with_items(app, &[&sophia, &file, &edit, &view, &window])?;
    install(
        app,
        MenuHandles {
            undo,
            filter,
            back,
            switch_project,
            window,
        },
    );
    Ok(menu)
}

/// 菜单已经装到应用上之后调：「窗口」菜单登记成系统的窗口菜单（系统往里列出打开的窗口）
pub fn after_setup<R: Runtime>(app: &AppHandle<R>) {
    if let Some(slot) = app.try_state::<MenuSlot<R>>() {
        if let Some(h) = lock(&slot.handles).as_ref() {
            let _ = h.window.set_as_windows_menu_for_nsapp();
        }
    }
}

/// 换了界面语言：按当前语言重建整套菜单装上，重新登记「窗口」菜单，再套回最近一次的启用状态
/// （spec 2026-09-30-language-and-theme R12）。要在主线程上调
pub fn rebuild<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let menu = build(app)?;
    app.set_menu(menu)?;
    after_setup(app);
    if let Some(slot) = app.try_state::<MenuSlot<R>>() {
        let state = *lock(&slot.state);
        apply_state(&slot, state);
    }
    Ok(())
}

fn apply_state<R: Runtime>(slot: &MenuSlot<R>, state: MenuState) {
    if let Some(h) = lock(&slot.handles).as_ref() {
        let _ = h.undo.set_enabled(state.undo);
        let _ = h.filter.set_enabled(state.filter);
        let _ = h.back.set_enabled(state.back);
        let _ = h.switch_project.set_enabled(state.switch_project);
    }
}

/// 自定义项被按下：把主窗口带到前面（窗口可能藏在菜单栏里），再把命令发给它。
/// 「退出 Sophia」发 `quit-requested`：确认框出在主窗口正中
pub fn on_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    let id = event.id().as_ref();
    let (name, payload) = if id == QUIT.id {
        (crate::quit::QUIT_REQUESTED, String::new())
    } else {
        match command_for(id) {
            Some(command) => (EVENT, command),
            None => return,
        }
    };
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    let _ = app.emit_to("main", name, payload);
}

/// 前端报界面状态：这几项跟着开关。没装菜单（非 macOS）时什么都不做
#[tauri::command]
pub fn set_menu_state(app: AppHandle, state: MenuState) {
    if let Some(slot) = app.try_state::<MenuSlot<tauri::Wry>>() {
        *lock(&slot.state) = state;
        apply_state(&slot, state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 自定义项的_id_互不相同且都认得出() {
        let mut ids: Vec<&str> = ITEMS.iter().map(|i| i.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), ITEMS.len());
        for i in ITEMS {
            assert_eq!(command_for(i.id).as_deref(), Some(i.id));
        }
        assert_eq!(command_for("dest-skills").as_deref(), Some("dest-skills"));
        assert_eq!(command_for("dest-mcp").as_deref(), Some("dest-mcp"));
        assert_eq!(command_for("dest-models").as_deref(), Some("dest-models"));
        assert_eq!(command_for("dest-usage").as_deref(), Some("dest-usage"));
        assert_eq!(command_for("dest-sessions"), None);
        assert_eq!(command_for("tab-skills"), None);
        assert_eq!(command_for("quit"), None);
        assert_eq!(command_for(""), None);
    }

    #[test]
    fn 快捷键按规范() {
        let acc = |i: &Item| i.accelerator;
        assert_eq!(acc(&SETTINGS), Some("CmdOrCtrl+,"));
        assert_eq!(acc(&FILTER), Some("CmdOrCtrl+F"));
        assert_eq!(acc(&UNDO), Some("CmdOrCtrl+Z"));
        assert_eq!(acc(&SELECT_ALL), Some("CmdOrCtrl+A"));
        assert_eq!(acc(&BACK), Some("CmdOrCtrl+["));
        assert_eq!(acc(&SWITCH_PROJECT), Some("CmdOrCtrl+P"));
        assert_eq!(acc(&QUIT), Some("CmdOrCtrl+Q"));
        // 从链接 / 配置安装不给快捷键（#624 画板拍板：⇧⌘M 与 ⌘M 最小化只差一个 ⇧）
        assert_eq!(acc(&INSTALL_LINK), None);
        assert_eq!(acc(&INSTALL_CONFIG), None);
        // 要再操作一步的项带省略号
        for i in [
            &SETTINGS,
            &CHECK_UPDATE,
            &INSTALL_LINK,
            &INSTALL_CONFIG,
            &ADD_SOURCE,
            &ADD_PROJECT,
            &SWITCH_PROJECT,
        ] {
            assert!((i.text)().ends_with('…'), "{} 应带 …", (i.text)());
        }
    }

    #[test]
    fn 显示菜单的目的地项由目的地表生成_快捷键按表() {
        let items: Vec<_> = destinations().iter().map(dest_item).collect();
        assert_eq!(
            items,
            vec![
                ("dest-skills".into(), "Skills".into(), "CmdOrCtrl+1".into()),
                ("dest-mcp".into(), "MCP".into(), "CmdOrCtrl+2".into()),
                ("dest-models".into(), "模型".into(), "CmdOrCtrl+3".into()),
                ("dest-usage".into(), "用量".into(), "CmdOrCtrl+4".into()),
            ]
        );
        // 以后插一项（会话 ⌘5）：用它自己写的键，不按先后推算
        let sessions = Destination {
            id: "sessions".into(),
            label_key: "shell.dest.skills".into(),
            shortcut: "CmdOrCtrl+5".into(),
            scoped: true,
        };
        assert_eq!(dest_item(&sessions).2, "CmdOrCtrl+5");
    }

    #[test]
    fn 界面状态按驼峰读() {
        let s: MenuState = serde_json::from_str(
            r#"{"undo":true,"filter":false,"back":true,"switchProject":true}"#,
        )
        .unwrap();
        assert_eq!(
            s,
            MenuState {
                undo: true,
                filter: false,
                back: true,
                switch_project: true
            }
        );
    }
}
