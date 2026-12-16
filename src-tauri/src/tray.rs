//! 菜单栏入口（docs/specs/2026-09-21-tray.md）：常驻图标、弹出面板、关窗不退出（关窗直接藏到菜单栏，什么都不弹，#403）。
//!
//! 面板是应用自己的一个无边框小窗（标签 `tray`），和主窗口同一份前端产物，换成不激活应用的
//! NSPanel（tauri-nspanel）：弹出不把 Sophia 切到前台，主窗口不跟着冒出来。左右键都弹这一个面板。
//! 仅 macOS：模型注入本身只支持 macOS，别的系统上这个入口没有东西可放。
use serde::Serialize;

/// 主窗口与面板窗口的标签
pub const MAIN: &str = "main";
pub const PANEL: &str = "tray";

/// 面板宽度（逻辑像素）。高度由内容决定，前端量好了报上来
/// 300（2026-09-30）：读数最长「剩 100% · 23 小时 59 分后重置」约 168 + 间距 12 + 常见最长窗口名「本周 · Sonnet」约 80，
/// 内容区（减左右各 16）要 260；280 放不下。更长的服务端窗口名截断、悬停出全名（UsageWindows）
pub const PANEL_WIDTH: f64 = 300.0;
const PANEL_MIN_HEIGHT: f64 = 80.0;
const PANEL_MAX_HEIGHT: f64 = 640.0;
/// 面板与屏幕边缘至少留这么多（点）
const EDGE_MARGIN: f64 = 8.0;

#[derive(Debug, Clone, Serialize)]
pub struct Navigate {
    /// "models" / "settings" / "usage"；None 表示只把窗口带到前面
    pub page: Option<String>,
    /// 面板里做不成的事，带到主窗口去说
    pub error: Option<String>,
}

/// 面板左上角放哪：点击处正下方、水平居中；贴近屏幕边缘时往回收，整体不出屏（单位随调用方，现用 Cocoa 的点）。
/// `icon` 是 (x, y, 宽, 高)，`screen` 是所在显示器的 (x, 宽)。
pub fn panel_origin(
    icon: (f64, f64, f64, f64),
    panel_width: f64,
    screen: (f64, f64),
    margin: f64,
) -> (f64, f64) {
    let (icon_x, icon_y, icon_w, icon_h) = icon;
    let (screen_x, screen_w) = screen;
    let centered = icon_x + icon_w / 2.0 - panel_width / 2.0;
    let min = screen_x + margin;
    let max = screen_x + screen_w - panel_width - margin;
    // 屏幕比面板还窄时 max < min：贴左
    let x = if max < min {
        min
    } else {
        centered.clamp(min, max)
    };
    (x, icon_y + icon_h)
}

pub fn clamp_panel_height(height: f64) -> f64 {
    if height.is_finite() {
        height.clamp(PANEL_MIN_HEIGHT, PANEL_MAX_HEIGHT)
    } else {
        PANEL_MIN_HEIGHT
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri::{
        AppHandle, Emitter, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
    };
    use tauri_nspanel::{CollectionBehavior, ManagerExt, PanelLevel, StyleMask, WebviewWindowExt};

    /// 面板的 NSPanel 子类。放进子模块：`tauri_panel!` 会在所在模块里 `use` 一批 AppKit 名字
    mod class {
        tauri_nspanel::tauri_panel! {
            panel!(SophiaTrayPanel {
                config: {
                    // 要能成为 key window：Esc、输入框、开关都靠键盘焦点
                    can_become_key_window: true,
                    // 不当 main window：主窗口的「当前窗口」身份不被面板抢走
                    can_become_main_window: false,
                    is_floating_panel: true,
                    // NSPanel 默认在应用失活时自己藏起来；收起统一走失焦（Focused(false)），
                    // 那条路会记下收起时刻给 REOPEN_GUARD 用
                    hides_on_deactivate: false
                }
            })
        }
    }

    /// 面板失焦收起的时刻。点菜单栏图标会先让面板失焦收起、紧接着又收到一次点击：
    /// 不记这个时刻的话，想关面板的那一下会把它又弹出来
    #[derive(Default)]
    pub struct PanelState {
        hidden_at: Mutex<Option<Instant>>,
    }
    const REOPEN_GUARD: Duration = Duration::from_millis(250);

    pub fn show_main(app: &AppHandle) {
        if let Some(window) = app.get_webview_window(MAIN) {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }

    pub fn hide_panel(app: &AppHandle) {
        if let Some(panel) = app.get_webview_window(PANEL) {
            let _ = panel.hide();
        }
    }

    fn toggle_panel(app: &AppHandle) {
        let Some(panel) = app.get_webview_window(PANEL) else {
            return;
        };
        if panel.is_visible().unwrap_or(false) {
            let _ = panel.hide();
            return;
        }
        let state = app.state::<PanelState>();
        let just_hidden = state
            .hidden_at
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_some_and(|at| at.elapsed() < REOPEN_GUARD);
        if just_hidden {
            return;
        }

        place_under_menu_bar(&panel);
        // 不能用 WebviewWindow::show / set_focus：tauri 的 set_focus 会激活整个应用，
        // 主窗口哪怕压在别的应用后面也会跟着跳到最前。非激活面板只 orderFront + makeKey
        match app.get_webview_panel(PANEL) {
            Ok(ns_panel) => ns_panel.show_and_make_key(),
            Err(_) => {
                let _ = panel.show();
            }
        }
    }

    /// 把面板窗口换成不激活应用的 NSPanel（tauri-nspanel）。
    /// 换类只改对象的 isa，tauri 的窗口委托不动：失焦照旧收到 `WindowEvent::Focused(false)`
    fn make_nonactivating(panel: &tauri::WebviewWindow) -> tauri::Result<()> {
        let ns_panel = panel.to_panel::<class::SophiaTrayPanel>()?;
        // 只加 NonactivatingPanel 一位，保留 tauri 建窗时的其余样式
        if let Err(e) = ns_panel.add_style_mask(StyleMask::empty().nonactivating_panel().into()) {
            log::warn!("托盘面板设不成非激活：{e}");
        }
        // 菜单栏下拉的层级：与状态栏同层，压在普通窗口和浮动窗口之上
        ns_panel.set_level(PanelLevel::Status.value());
        // 所有桌面空间都能弹出；别的应用全屏时也能盖在它上面
        ns_panel.set_collection_behavior(
            CollectionBehavior::new()
                .can_join_all_spaces()
                .full_screen_auxiliary()
                .into(),
        );
        Ok(())
    }

    /// 面板的原生窗口细节（DESIGN「托盘面板」；2026-09-30 起是 macOS 菜单风格，spec 2026-09-30-language-and-theme R14）：
    /// - 不要系统默认的出现动画——普通窗口 orderFront 时会从中心放大弹出，菜单栏面板应当直接出现在图标下
    /// - 窗口本身透明，内容层按圆角裁切（同系统菜单）；带系统窗口投影
    /// - 网页底下垫系统材质，网页不画底（WKWebView 的 `drawsBackground` 关掉；页面根背景透明见 TrayPanel.css）。
    ///   磨砂与深浅色由系统给，「降低透明度」打开时也由系统换成不透明的底。不需要 Tauri 的 macOS 私有接口开关
    ///   （2026-09-30 真机验证）。材质见 `backdrop`
    fn style_panel(panel: &tauri::WebviewWindow) {
        use objc2::MainThreadMarker;
        use objc2_app_kit::{NSColor, NSWindow, NSWindowAnimationBehavior, NSWindowOrderingMode};
        let Ok(ptr) = panel.ns_window() else {
            return;
        };
        // SAFETY: tauri 给的是这个面板的 NSWindow 指针，窗口与本函数都在主线程（setup 期间）
        let window: &NSWindow = unsafe { &*ptr.cast::<NSWindow>() };
        window.setAnimationBehavior(NSWindowAnimationBehavior::None);
        window.setOpaque(false);
        window.setBackgroundColor(Some(&NSColor::clearColor()));
        window.setHasShadow(true);
        let Some(view) = window.contentView() else {
            return;
        };
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let (material, radius) = backdrop(mtm, view.bounds());
        view.setWantsLayer(true);
        if let Some(layer) = view.layer() {
            layer.setCornerRadius(radius);
            layer.setMasksToBounds(true);
        }
        view.addSubview_positioned_relativeTo(&material, NSWindowOrderingMode::Below, None);
        // 网页不画底：wry 的 WKWebView 子类。真机上类名是 `NSKVONotifying_wry::wkwebview::…::WryWebView…`，
        // 不含「WKWebView」原样，按小写的 webview 认（刚垫进去的材质层类名里没有它）
        for sub in view.subviews().iter() {
            let class = sub.class().name().to_string_lossy().to_lowercase();
            if !class.contains("webview") {
                continue;
            }
            let no = objc2_foundation::NSNumber::new_bool(false);
            let key = objc2_foundation::NSString::from_str("drawsBackground");
            // SAFETY: KVC 设 WKWebView 的 drawsBackground（WebKit 认这个键，Tauri 的透明窗口走的也是它）；主线程
            unsafe {
                let _: () = objc2::msg_send![&*sub, setValue: &*no, forKey: &*key];
            }
        }
    }

    /// 垫在网页底下的系统材质与面板圆角（#618）：
    /// - macOS 26 起是新玻璃（`NSGlassEffectView`，style regular，圆角 12，同原生菜单）。2026-11-12 真机并排比过：
    ///   老菜单材质把背后的颜色抹成一片发白 / 发灰的雾，新玻璃和系统自己弹出的菜单一样，颜色透过来、只是被模糊
    /// - 更早的系统没有这个类：照旧老菜单材质（`NSVisualEffectView` material Menu、垫在窗口后面的桌面上、常亮），圆角 10
    ///
    /// 按类在不在判断，不按系统版本号：类不在时直接用它会在运行时找不到类而崩
    fn backdrop(
        mtm: objc2::MainThreadMarker,
        frame: objc2_foundation::NSRect,
    ) -> (objc2::rc::Retained<objc2_app_kit::NSView>, f64) {
        use objc2::rc::Retained;
        use objc2_app_kit::{
            NSAutoresizingMaskOptions, NSGlassEffectView, NSGlassEffectViewStyle, NSView,
            NSVisualEffectBlendingMode, NSVisualEffectMaterial, NSVisualEffectState,
            NSVisualEffectView,
        };
        let fill = NSAutoresizingMaskOptions::ViewWidthSizable
            | NSAutoresizingMaskOptions::ViewHeightSizable;
        if objc2::runtime::AnyClass::get(c"NSGlassEffectView").is_some() {
            const GLASS_RADIUS: f64 = 12.0;
            let glass = NSGlassEffectView::initWithFrame(mtm.alloc::<NSGlassEffectView>(), frame);
            glass.setStyle(NSGlassEffectViewStyle::Regular);
            glass.setCornerRadius(GLASS_RADIUS);
            glass.setAutoresizingMask(fill);
            return (Retained::into_super(glass), GLASS_RADIUS);
        }
        const MENU_RADIUS: f64 = 10.0;
        let material = NSVisualEffectView::initWithFrame(mtm.alloc::<NSVisualEffectView>(), frame);
        material.setMaterial(NSVisualEffectMaterial::Menu);
        material.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
        material.setState(NSVisualEffectState::Active);
        material.setAutoresizingMask(fill);
        let view: Retained<NSView> = Retained::into_super(material);
        (view, MENU_RADIUS)
    }

    /// 把面板放到菜单栏下沿、点击处正下方（水平居中于点击处，夹在那块屏幕里）。
    ///
    /// 直接用 Cocoa 的屏幕坐标（左下为原点、单位点）：鼠标此刻的位置、它所在那块屏幕的
    /// `visibleFrame` 上沿就是菜单栏下沿。不走托盘事件给的图标矩形再经 tauri / tao 换算——
    /// 多块屏幕、缩放不同时那条换算会把面板放到屏幕中间（产品负责人真机：在页面中央弹出）
    fn place_under_menu_bar(panel: &tauri::WebviewWindow) {
        use objc2::MainThreadMarker;
        use objc2_app_kit::{NSEvent, NSScreen, NSWindow};
        use objc2_foundation::NSPoint;
        let (Ok(ptr), Some(mtm)) = (panel.ns_window(), MainThreadMarker::new()) else {
            return;
        };
        // SAFETY: tauri 给的是这个面板的 NSWindow 指针；托盘事件在主线程上处理
        let window: &NSWindow = unsafe { &*ptr.cast::<NSWindow>() };
        let mouse = NSEvent::mouseLocation();
        let screens = NSScreen::screens(mtm);
        let screen = screens.iter().find(|s| {
            let f = s.frame();
            mouse.x >= f.origin.x
                && mouse.x <= f.origin.x + f.size.width
                && mouse.y >= f.origin.y
                && mouse.y <= f.origin.y + f.size.height
        });
        let Some(screen) = screen else {
            return;
        };
        let frame = screen.frame();
        let visible = screen.visibleFrame();
        let top = visible.origin.y + visible.size.height;
        let width = window.frame().size.width;
        let (x, _) = panel_origin(
            (mouse.x, top, 0.0, 0.0),
            width,
            (frame.origin.x, frame.size.width),
            EDGE_MARGIN,
        );
        window.setFrameTopLeftPoint(NSPoint::new(x, top));
    }

    /// 图标建成了没有：登录项拉起时靠它决定要不要开主窗口（图标不在就没有别的入口，必须开）
    static ICON_BUILT: AtomicBool = AtomicBool::new(false);

    pub fn icon_built() -> bool {
        ICON_BUILT.load(Ordering::SeqCst)
    }

    /// 两步各自兜底：面板或图标任一步失败只记 WARN，应用照常起（spec prelaunch-five R1–R4）。
    /// 面板缺席：图标仍建，点击直接打开主窗口；图标缺席：没有菜单栏入口，Dock 与主窗口照旧
    pub fn setup(app: &tauri::App) {
        app.manage(PanelState::default());
        let panel_ok = match build_panel(app) {
            Ok(()) => true,
            Err(e) => {
                log::warn!("托盘面板没建成，菜单栏图标改为直接打开主窗口：{e}");
                false
            }
        };
        match build_icon(app, panel_ok) {
            Ok(()) => ICON_BUILT.store(true, Ordering::SeqCst),
            Err(e) => log::warn!("菜单栏图标没建成，这次没有菜单栏入口：{e}"),
        }
    }

    /// 面板窗口：启动时就建好、藏着，弹出时不用等前端加载
    fn build_panel(app: &tauri::App) -> tauri::Result<()> {
        if crate::diagnostics::tray_panel_fault() {
            return Err(tauri::Error::AssetNotFound(
                "SOPHIA_FAULT=tray-panel: injected failure".into(),
            ));
        }
        let panel = WebviewWindowBuilder::new(app, PANEL, WebviewUrl::App("index.html".into()))
            .title("Sophia")
            .inner_size(PANEL_WIDTH, 260.0)
            .decorations(false)
            .resizable(false)
            .shadow(false) // 零阴影（DESIGN「Elevation」）；边界由面板自己的 1px ink 描边给出
            .always_on_top(true)
            .skip_taskbar(true)
            .visible_on_all_workspaces(true)
            .visible(false)
            .build()?;
        // 先换成 NSPanel、改完样式掩码，再做动画与圆角：改样式掩码可能重建窗口边框视图，
        // 放在后面保证圆角、透明底落在最终的那一层上
        if let Err(e) = make_nonactivating(&panel) {
            // 半成品窗口留着没用：关掉，免得后面点图标弹出一个普通窗口
            let _ = panel.destroy();
            return Err(e);
        }
        style_panel(&panel);
        let handle = app.handle().clone();
        panel.on_window_event(move |event| {
            if let WindowEvent::Focused(false) = event {
                hide_panel(&handle);
                *handle
                    .state::<PanelState>()
                    .hidden_at
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(Instant::now());
            }
        });
        Ok(())
    }

    /// 左键、右键（双指）都弹同一个面板（DESIGN「托盘面板」）：图标只做一件事，
    /// 不再挂一份只有「打开 / 退出」的原生菜单——面板里就有这两项。
    /// 面板没建成时点击改为打开主窗口
    fn build_icon(app: &tauri::App, panel_ok: bool) -> tauri::Result<()> {
        if crate::diagnostics::tray_icon_fault() {
            return Err(tauri::Error::AssetNotFound(
                "SOPHIA_FAULT=tray-icon: injected failure".into(),
            ));
        }
        TrayIconBuilder::with_id("main")
            .icon(tauri::image::Image::from_bytes(include_bytes!(
                "../icons/tray.png"
            ))?)
            .icon_as_template(true) // 单色模板图，系统按深浅色着色：零色彩
            .tooltip("Sophia")
            .on_tray_icon_event(move |tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left | MouseButton::Right,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    if panel_ok {
                        toggle_panel(tray.app_handle());
                    } else {
                        show_main(tray.app_handle());
                    }
                }
            })
            .build(app)?;
        Ok(())
    }

    /// 关主窗口＝藏到菜单栏，不退出（R6），什么都不弹（#403：常驻菜单栏的应用都这样，菜单栏图标本身就说明还在跑；
    /// 「退出后第三方模型会停用」由退出前的确认说）。返回 true 表示这次关闭已被接管
    pub fn intercept_close(window: &tauri::Window, event: &WindowEvent) -> bool {
        let WindowEvent::CloseRequested { api, .. } = event else {
            return false;
        };
        if window.label() != MAIN {
            return false;
        }
        api.prevent_close();
        let _ = window.hide();
        true
    }

    /// 面板高度跟着内容走。上沿钉住不动：Cocoa 改窗口大小默认钉的是左下角，
    /// 内容一变面板就会往上或往下跳
    pub fn set_panel_height(app: &AppHandle, height: f64) {
        use objc2_app_kit::NSWindow;
        use objc2_foundation::{NSPoint, NSRect, NSSize};
        let height = clamp_panel_height(height);
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(panel) = handle.get_webview_window(PANEL) else {
                return;
            };
            let Ok(ptr) = panel.ns_window() else {
                let _ = panel.set_size(LogicalSize::new(PANEL_WIDTH, height));
                return;
            };
            // SAFETY: 主线程上取这个面板的 NSWindow；窗口在应用整个生命周期里都在
            let window: &NSWindow = unsafe { &*ptr.cast::<NSWindow>() };
            let f = window.frame();
            let top = f.origin.y + f.size.height;
            window.setFrame_display(
                NSRect::new(
                    NSPoint::new(f.origin.x, top - height),
                    NSSize::new(f.size.width, height),
                ),
                true,
            );
        });
    }

    pub fn navigate(app: &AppHandle, payload: Navigate) {
        hide_panel(app);
        show_main(app);
        let _ = app.emit_to(MAIN, "tray-navigate", payload);
    }
}

#[cfg(target_os = "macos")]
pub use imp::*;

// ----- 面板调用的命令：窗口的显示、隐藏走这里，不给面板窗口开放通用的窗口权限（退出走 quit.rs）-----

#[tauri::command]
pub fn tray_open_main(app: tauri::AppHandle, page: Option<String>, error: Option<String>) {
    #[cfg(target_os = "macos")]
    navigate(&app, Navigate { page, error });
    #[cfg(not(target_os = "macos"))]
    let _ = (app, page, error);
}

#[tauri::command]
pub fn tray_set_height(app: tauri::AppHandle, height: f64) {
    #[cfg(target_os = "macos")]
    set_panel_height(&app, height);
    #[cfg(not(target_os = "macos"))]
    let _ = (app, height);
}

#[tauri::command]
pub fn tray_hide(app: tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    hide_panel(&app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// AC9：图标正下方、水平居中
    #[test]
    fn panel_sits_centered_under_the_icon() {
        let (x, y) = panel_origin((1000.0, 0.0, 44.0, 48.0), 640.0, (0.0, 2880.0), 16.0);
        assert_eq!(x, 1000.0 + 22.0 - 320.0);
        assert_eq!(y, 48.0);
    }

    /// AC9：贴近屏幕右缘时往回收，整体不出屏
    #[test]
    fn panel_is_pulled_back_from_the_right_edge() {
        let (x, _) = panel_origin((2820.0, 0.0, 44.0, 48.0), 640.0, (0.0, 2880.0), 16.0);
        assert_eq!(x, 2880.0 - 640.0 - 16.0);
        assert!(x + 640.0 <= 2880.0);
    }

    #[test]
    fn panel_is_pulled_back_from_the_left_edge() {
        let (x, _) = panel_origin((4.0, 0.0, 44.0, 48.0), 640.0, (0.0, 2880.0), 16.0);
        assert_eq!(x, 16.0);
    }

    /// 副屏在主屏左边时坐标是负的：边界要用那块屏自己的原点
    #[test]
    fn panel_respects_a_monitor_with_a_negative_origin() {
        let (x, _) = panel_origin((-60.0, 0.0, 44.0, 48.0), 640.0, (-1920.0, 1920.0), 16.0);
        assert_eq!(x, -1920.0 + 1920.0 - 640.0 - 16.0);
        let (x, _) = panel_origin((-1900.0, 0.0, 44.0, 48.0), 640.0, (-1920.0, 1920.0), 16.0);
        assert_eq!(x, -1920.0 + 16.0);
    }

    #[test]
    fn a_screen_narrower_than_the_panel_pins_left_instead_of_panicking() {
        let (x, _) = panel_origin((100.0, 0.0, 44.0, 48.0), 640.0, (0.0, 600.0), 16.0);
        assert_eq!(x, 16.0);
    }

    #[test]
    fn panel_height_is_clamped_and_survives_nonsense() {
        assert_eq!(clamp_panel_height(300.0), 300.0);
        assert_eq!(clamp_panel_height(1.0), PANEL_MIN_HEIGHT);
        assert_eq!(clamp_panel_height(1e9), PANEL_MAX_HEIGHT);
        assert_eq!(clamp_panel_height(f64::NAN), PANEL_MIN_HEIGHT);
        assert_eq!(clamp_panel_height(f64::INFINITY), PANEL_MIN_HEIGHT);
    }
}
