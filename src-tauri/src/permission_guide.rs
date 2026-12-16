//! 授权引导浮条：打开系统设置的权限页，并在它的窗口下方放一条小浮窗，用户把 App 图标拖进列表就能授权，
//! 不用再点「+」去找 App。
//!
//! 做法（参考 MIT 的 PermissionFlow，思路自写）：深链打开权限页 → CGWindowList 读系统设置窗口位置（不需要任何权限）
//! → 不抢焦点的 NSPanel 跟随 → 以 .app 文件 URL 作为拖拽源。授权本身仍由用户在系统界面里完成，这里不绕过任何东西。
//!
//! 两种授权对象：Neo 主程序（`app_path = None`，本模块自己查到授权后收起），以及电脑控制助手
//! （宿主传 helper 的 .app 路径；只有宿主读得到 helper 的授权状态，由宿主调 `finish`）。

use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pane {
    Accessibility,
    ScreenCapture,
}

impl Pane {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "accessibility" => Some(Self::Accessibility),
            "screenCapture" => Some(Self::ScreenCapture),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

const PANEL_WIDTH: f64 = 440.0;
const PADDING: f64 = 12.0;
const TITLE_HEIGHT: f64 = 20.0;
const ROW_HEIGHT: f64 = 48.0;
const FOOTNOTE_HEIGHT: f64 = 16.0;
const PANEL_GAP: f64 = 10.0;
/// 系统设置左侧边栏的大致宽度：浮条对着右边的列表居中，不对着整个窗口居中。
const SETTINGS_SIDEBAR_WIDTH: f64 = 230.0;

/// 从上到下：指引一行、App 条目一行，录屏再多一行小字。
fn panel_height(has_footnote: bool) -> f64 {
    let base = PADDING + TITLE_HEIGHT + 10.0 + ROW_HEIGHT + PADDING;
    if has_footnote { base + FOOTNOTE_HEIGHT + 8.0 } else { base }
}

/// 浮条位置（AppKit 坐标，原点左下）：优先贴在设置窗口下方；下方放不下就压在窗口底部以内。
fn panel_origin(settings: Rect, visible: Rect, height: f64) -> (f64, f64) {
    let sidebar = SETTINGS_SIDEBAR_WIDTH.min(settings.width / 2.0);
    let list_center = settings.x + sidebar + (settings.width - sidebar) / 2.0;
    let max_x = (visible.x + visible.width - PANEL_WIDTH).max(visible.x);
    let x = (list_center - PANEL_WIDTH / 2.0).clamp(visible.x, max_x);
    let below = settings.y - PANEL_GAP - height;
    let y = if below >= visible.y {
        below
    } else {
        (settings.y + PANEL_GAP).max(visible.y)
    };
    (x, y)
}

/// CGWindowList 的原点在主屏左上、y 向下；AppKit 的原点在主屏左下、y 向上。
fn to_appkit(rect: Rect, primary_height: f64) -> Rect {
    Rect { y: primary_height - rect.y - rect.height, ..rect }
}

/// 可执行文件所在的最外层 .app；开发态裸跑没有 .app，返回 None（只打开设置页，不出浮条）。
fn enclosing_app_bundle(exe: &Path) -> Option<PathBuf> {
    exe.ancestors()
        .filter(|path| path.extension().is_some_and(|ext| ext == "app"))
        .last()
        .map(Path::to_path_buf)
}

fn validate_app_path(raw: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(raw);
    if !path.is_absolute() || path.extension().is_none_or(|ext| ext != "app") || !path.is_dir() {
        return Err("permission guide: app path is not an existing .app bundle".into());
    }
    Ok(path)
}

struct GuideCopy {
    title: String,
    footnote: Option<&'static str>,
    granted: &'static str,
    close: &'static str,
}

fn copy_for(language: crate::menu_i18n::Language, pane: Pane, own_app: bool, app_name: &str) -> GuideCopy {
    use crate::menu_i18n::Language::{En, Zh};
    // 只有 Neo 自己的录屏授权后面会跟着系统的两个弹窗。
    let dialogs_follow = own_app && pane == Pane::ScreenCapture;
    match language {
        Zh => GuideCopy {
            title: format!("把 {app_name} 拖到上面的列表里"),
            footnote: dialogs_follow.then_some("系统问要不要退出时选「以后」，再问能否录屏时选「允许」。"),
            granted: "已允许",
            close: "关闭",
        },
        En => GuideCopy {
            title: format!("Drag {app_name} into the list above"),
            footnote: dialogs_follow.then_some("If asked to quit, choose Later. If asked about recording, choose Allow."),
            granted: "Allowed",
            close: "Close",
        },
    }
}

pub use imp::{finish, init, show};

mod imp {
    use super::{
        copy_for, enclosing_app_bundle, panel_height, panel_origin, to_appkit, validate_app_path, Pane, Rect, FOOTNOTE_HEIGHT,
        PADDING, PANEL_WIDTH, ROW_HEIGHT, TITLE_HEIGHT,
    };
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::{AnyObject, ProtocolObject};
    use objc2::{class, define_class, msg_send, sel, AllocAnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, Message};
    use objc2_app_kit::{
        NSBackingStoreType, NSBezierPath, NSButton, NSColor, NSCursor, NSDragOperation, NSDraggingContext, NSDraggingItem,
        NSDraggingSession, NSDraggingSource, NSEvent, NSFont, NSImage, NSImageView, NSPanel, NSRunningApplication, NSScreen,
        NSTextAlignment, NSTextField, NSTrackingArea, NSTrackingAreaOptions, NSView, NSVisualEffectBlendingMode,
        NSVisualEffectMaterial, NSVisualEffectState, NSVisualEffectView, NSWindowCollectionBehavior, NSWindowStyleMask,
        NSWorkspace,
    };
    use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString, NSURL};
    use std::cell::Cell;
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::OnceLock;
    use std::time::{Duration, Instant};
    use tauri::AppHandle;

    const SETTINGS_BUNDLE_ID: &str = "com.apple.systempreferences";
    const FOLLOW_INTERVAL: Duration = Duration::from_millis(100);
    const GRANT_CHECK_INTERVAL: Duration = Duration::from_secs(1);
    const SETTINGS_LAUNCH_GRACE: Duration = Duration::from_secs(15);
    const GUIDE_TIMEOUT: Duration = Duration::from_secs(300);
    /// NSFloatingWindowLevel：盖在设置窗口上，但低于系统授权弹窗。
    const FLOATING_WINDOW_LEVEL: isize = 3;
    const ICON_SIZE: f64 = 34.0;
    const PANEL_RADIUS: f64 = 18.0;
    const ROW_RADIUS: f64 = 10.0;
    const ENTRANCE: Duration = Duration::from_millis(280);
    const ENTRANCE_RISE: f64 = 14.0;
    const FADE_OUT: Duration = Duration::from_millis(220);
    /// 授权成功后绿勾停留的时间，让用户看清再收起。
    const GRANTED_LINGER: Duration = Duration::from_millis(1100);

    static APP: OnceLock<AppHandle> = OnceLock::new();
    /// 每次 show / hide 加一；旧的跟随线程发现不是自己这一代就退出，保证同时只有一条浮条。
    static GENERATION: AtomicU64 = AtomicU64::new(0);
    static DRAGGING: AtomicBool = AtomicBool::new(false);
    /// 宿主确认助手已授权的那一代浮条。
    static FINISHED: AtomicU64 = AtomicU64::new(0);

    struct Guide {
        generation: u64,
        panel: Retained<NSPanel>,
        view: Retained<GuideView>,
        /// 入场动画播完之前不跟随，否则会把动画打断。
        settled_at: Instant,
    }

    thread_local! {
        static GUIDE: RefCell<Option<Guide>> = const { RefCell::new(None) };
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> *mut c_void;
    }

    pub fn init(app: &AppHandle) {
        let _ = APP.set(app.clone());
    }

    /// 打开权限页并显示浮条。返回 Ok 表示设置页已打开；浮条是锦上添花，拿不到 .app 时只打开设置页。
    pub fn show(pane: Pane, app_path: Option<&str>) -> Result<(), String> {
        let own_app = app_path.is_none();
        let bundle = match app_path {
            Some(raw) => Some(validate_app_path(raw)?),
            None => std::env::current_exe().ok().and_then(|exe| enclosing_app_bundle(&exe)),
        };
        let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        open_settings(pane)?;
        if own_app && own_app_granted(pane) {
            close_panel();
            return Ok(());
        }
        let Some(bundle) = bundle else {
            eprintln!("[permission_guide] not running from an .app bundle, drag panel skipped");
            return Ok(());
        };
        std::thread::Builder::new()
            .name("permission-guide".into())
            .spawn(move || follow(generation, pane, own_app, &bundle))
            .map_err(|error| format!("permission guide thread: {error}"))?;
        Ok(())
    }

    /// 宿主查到助手已授权：显示绿勾后收起。没有浮条时什么也不做。
    pub fn finish() {
        FINISHED.store(GENERATION.load(Ordering::SeqCst), Ordering::SeqCst);
    }

    fn dismiss() {
        GENERATION.fetch_add(1, Ordering::SeqCst);
        close_panel();
    }

    fn open_settings(pane: Pane) -> Result<(), String> {
        let anchor = match pane {
            Pane::Accessibility => "Privacy_Accessibility",
            Pane::ScreenCapture => "Privacy_ScreenCapture",
        };
        let status = Command::new("/usr/bin/open")
            .arg(format!("x-apple.systempreferences:com.apple.preference.security?{anchor}"))
            .status()
            .map_err(|error| format!("Failed to open system settings: {error}"))?;
        if status.success() { Ok(()) } else { Err(format!("open system settings exited with {status}")) }
    }

    fn own_app_granted(pane: Pane) -> bool {
        match pane {
            Pane::Accessibility => crate::env_assist_passive::check_accessibility(),
            Pane::ScreenCapture => crate::env_assist_passive::check_screen_capture(),
        }
        .unwrap_or(false)
    }

    fn current(generation: u64) -> bool {
        GENERATION.load(Ordering::SeqCst) == generation
    }

    fn follow(generation: u64, pane: Pane, own_app: bool, bundle: &Path) {
        let started = Instant::now();
        let mut settings_seen = false;
        let mut last_check = Instant::now();
        while current(generation) && started.elapsed() < GUIDE_TIMEOUT {
            let (running, frame) = autoreleasepool(|_| settings_window());
            if running {
                settings_seen = true;
            } else if settings_seen || started.elapsed() > SETTINGS_LAUNCH_GRACE {
                break;
            }
            place_panel(generation, pane, own_app, bundle.to_path_buf(), frame);
            let granted = if own_app {
                last_check.elapsed() >= GRANT_CHECK_INTERVAL && {
                    last_check = Instant::now();
                    own_app_granted(pane)
                }
            } else {
                FINISHED.load(Ordering::SeqCst) == generation
            };
            if granted {
                on_main(move |_| {
                    GUIDE.with_borrow(|slot| {
                        if let Some(guide) = slot.as_ref().filter(|guide| guide.generation == generation) {
                            guide.view.show_granted();
                        }
                    });
                });
                if own_app && pane == Pane::ScreenCapture {
                    trigger_direct_capture_prompt();
                }
                std::thread::sleep(GRANTED_LINGER);
                break;
            }
            std::thread::sleep(FOLLOW_INTERVAL);
        }
        if current(generation) {
            close_panel();
        }
    }

    /// macOS 15+ 在 App 第一次真正截屏时还会再问一次「能否直接访问屏幕」。授权刚通过就截 1 个点，
    /// 让这个弹窗紧跟着授权出现，而不是等到任务做到一半才冒出来。截图立刻删除。
    fn trigger_direct_capture_prompt() {
        let path = std::env::temp_dir().join(format!("neo-permission-check-{}.png", std::process::id()));
        if let Err(error) = Command::new("/usr/sbin/screencapture").args(["-x", "-R0,0,1,1"]).arg(&path).status() {
            eprintln!("[permission_guide] post-grant capture failed: {error}");
        }
        let _ = std::fs::remove_file(path);
    }

    /// (系统设置是否在运行, 它当前可见的主窗口位置)。窗口列表的位置和进程号不需要录屏权限。
    fn settings_window() -> (bool, Option<Rect>) {
        let apps = NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(SETTINGS_BUNDLE_ID));
        let Some(app) = apps.firstObject() else {
            return (false, None);
        };
        let pid = i64::from(app.processIdentifier());
        // kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements
        let raw = unsafe { CGWindowListCopyWindowInfo(1 | 16, 0) };
        // SAFETY: CFArray<CFDictionary<CFString, _>> 与 NSArray/NSDictionary 免费桥接；Copy 规则返回 +1 引用。
        let Some(windows) = (unsafe { Retained::from_raw(raw.cast::<NSArray<NSDictionary<NSString, AnyObject>>>()) }) else {
            return (true, None);
        };
        let frame = windows.iter().find_map(|window| {
            if number(&window, "kCGWindowOwnerPID")? as i64 != pid || number(&window, "kCGWindowLayer")? != 0.0 {
                return None;
            }
            let bounds = window.objectForKey(&NSString::from_str("kCGWindowBounds"))?;
            let bounds = bounds.downcast_ref::<NSDictionary>()?;
            // SAFETY: CGWindowList 的 bounds 字典键都是字符串。
            let bounds: &NSDictionary<NSString, AnyObject> = unsafe { bounds.cast_unchecked() };
            let rect = Rect {
                x: number(bounds, "X")?,
                y: number(bounds, "Y")?,
                width: number(bounds, "Width")?,
                height: number(bounds, "Height")?,
            };
            // 过滤工具提示一类的小窗。
            (rect.width > 300.0 && rect.height > 200.0).then_some(rect)
        });
        (true, frame)
    }

    fn number(dict: &NSDictionary<NSString, AnyObject>, key: &str) -> Option<f64> {
        dict.objectForKey(&NSString::from_str(key))?.downcast_ref::<NSNumber>().map(|value| value.doubleValue())
    }

    fn on_main(task: impl FnOnce(MainThreadMarker) + Send + 'static) {
        let Some(app) = APP.get() else {
            eprintln!("[permission_guide] app handle not ready");
            return;
        };
        let result = app.run_on_main_thread(move || {
            if let Some(mtm) = MainThreadMarker::new() {
                task(mtm);
            }
        });
        if let Err(error) = result {
            eprintln!("[permission_guide] main thread dispatch failed: {error}");
        }
    }

    fn close_panel() {
        on_main(|_| {
            DRAGGING.store(false, Ordering::SeqCst);
            let Some(guide) = GUIDE.with_borrow_mut(Option::take) else {
                return;
            };
            animate(FADE_OUT, || {
                // SAFETY: animator 代理接受 NSWindow 自己的属性设置方法。
                unsafe {
                    let proxy: Retained<AnyObject> = msg_send![&guide.panel, animator];
                    let _: () = msg_send![&proxy, setAlphaValue: 0.0f64];
                }
            });
            // SAFETY: performSelector 会持有 panel 直到 orderOut: 执行完。
            unsafe {
                let _: () = msg_send![&guide.panel, performSelector: sel!(orderOut:), withObject: None::<&AnyObject>, afterDelay: FADE_OUT.as_secs_f64()];
            }
        });
    }

    fn animate(duration: Duration, changes: impl FnOnce()) {
        // SAFETY: NSAnimationContext 的成组动画，只在主线程调用，begin / end 成对。
        unsafe {
            let _: () = msg_send![class!(NSAnimationContext), beginGrouping];
            let context: Retained<AnyObject> = msg_send![class!(NSAnimationContext), currentContext];
            let _: () = msg_send![&context, setDuration: duration.as_secs_f64()];
        }
        changes();
        // SAFETY: 同上。
        unsafe {
            let _: () = msg_send![class!(NSAnimationContext), endGrouping];
        }
    }

    fn reduce_motion() -> bool {
        NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion()
    }

    fn place_panel(generation: u64, pane: Pane, own_app: bool, bundle: PathBuf, frame: Option<Rect>) {
        on_main(move |mtm| {
            if !current(generation) {
                return;
            }
            GUIDE.with_borrow_mut(|slot| {
                if slot.as_ref().is_none_or(|guide| guide.generation != generation) {
                    let (panel, view) = build_panel(mtm, pane, own_app, &bundle);
                    let guide = Guide { generation, panel, view, settled_at: Instant::now() };
                    if let Some(old) = slot.replace(guide) {
                        old.panel.orderOut(None);
                    }
                }
                let Some(guide) = slot.as_mut() else { return };
                if DRAGGING.load(Ordering::SeqCst) || Instant::now() < guide.settled_at {
                    return;
                }
                let panel = &guide.panel;
                let settings_in_front = NSWorkspace::sharedWorkspace()
                    .frontmostApplication()
                    .and_then(|app| app.bundleIdentifier())
                    .is_some_and(|id| id.to_string() == SETTINGS_BUNDLE_ID);
                let size = panel.frame().size;
                let target = frame.filter(|_| settings_in_front).and_then(|frame| locate(mtm, frame, size.height));
                let Some((x, y)) = target else {
                    panel.orderOut(None);
                    return;
                };
                // 系统图标是异步加载的，首帧可能只有占位框；跟随时重画，图标一到就换上。
                (&**guide.view.ivars().icon_view as &NSView).setNeedsDisplay(true);
                if panel.isVisible() {
                    panel.setFrameOrigin(NSPoint::new(x, y));
                    return;
                }
                let rise = if reduce_motion() { 0.0 } else { ENTRANCE_RISE };
                panel.setAlphaValue(0.0);
                panel.setFrameOrigin(NSPoint::new(x, y - rise));
                panel.orderFrontRegardless();
                animate(ENTRANCE, || {
                    // SAFETY: animator 代理接受 NSWindow 自己的属性设置方法。
                    unsafe {
                        let proxy: Retained<AnyObject> = msg_send![panel, animator];
                        let _: () = msg_send![&proxy, setAlphaValue: 1.0f64];
                        let _: () = msg_send![&proxy, setFrame: NSRect::new(NSPoint::new(x, y), size), display: true];
                    }
                });
                guide.settled_at = Instant::now() + ENTRANCE;
            });
        });
    }

    fn locate(mtm: MainThreadMarker, frame: Rect, height: f64) -> Option<(f64, f64)> {
        let screens = NSScreen::screens(mtm);
        let settings = to_appkit(frame, screens.firstObject()?.frame().size.height);
        let (cx, cy) = (settings.x + settings.width / 2.0, settings.y + settings.height / 2.0);
        let screen = screens
            .iter()
            .find(|screen| {
                let f = screen.frame();
                cx >= f.origin.x && cx < f.origin.x + f.size.width && cy >= f.origin.y && cy < f.origin.y + f.size.height
            })
            .or_else(|| screens.firstObject())?;
        let v = screen.visibleFrame();
        let visible = Rect { x: v.origin.x, y: v.origin.y, width: v.size.width, height: v.size.height };
        Some(panel_origin(settings, visible, height))
    }

    fn rect(x: f64, y: f64, width: f64, height: f64) -> NSRect {
        NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
    }

    /// 只在 drawRect: 里用：加透明度会把动态颜色按当前外观定死，画的时候外观才是对的。
    fn muted(alpha: f64) -> Retained<NSColor> {
        NSColor::labelColor().colorWithAlphaComponent(alpha)
    }

    // 次要元素：系统的次级颜色在毛玻璃上会淡到看不清，所以一律用正文色 + 控件透明度，深浅色切换也跟得上。
    fn label(mtm: MainThreadMarker, text: &str, font: &NSFont, color: &NSColor, frame: NSRect) -> Retained<NSTextField> {
        let field = NSTextField::labelWithString(&NSString::from_str(text), mtm);
        field.setFont(Some(font));
        field.setTextColor(Some(color));
        field.setFrame(frame);
        field
    }

    fn symbol(mtm: MainThreadMarker, name: &str, tint: &NSColor, frame: NSRect) -> Retained<NSImageView> {
        let view = NSImageView::initWithFrame(NSImageView::alloc(mtm), frame);
        view.setImage(NSImage::imageWithSystemSymbolName_accessibilityDescription(&NSString::from_str(name), None).as_deref());
        view.setImageScaling(objc2_app_kit::NSImageScaling::ScaleProportionallyUpOrDown);
        view.setContentTintColor(Some(tint));
        view
    }

    /// 箭头轻轻上下浮动，指向上面的列表。
    fn bob(view: &NSView) {
        view.setWantsLayer(true);
        // SAFETY: CABasicAnimation 的标准键值；wantsLayer 之后 layer 存在。
        unsafe {
            let animation: Retained<AnyObject> =
                msg_send![class!(CABasicAnimation), animationWithKeyPath: &*NSString::from_str("transform.translation.y")];
            let _: () = msg_send![&animation, setFromValue: &*NSNumber::new_f64(-1.5)];
            let _: () = msg_send![&animation, setToValue: &*NSNumber::new_f64(2.5)];
            let _: () = msg_send![&animation, setDuration: 0.7f64];
            let _: () = msg_send![&animation, setAutoreverses: true];
            let _: () = msg_send![&animation, setRepeatCount: f32::INFINITY];
            let timing: Retained<AnyObject> =
                msg_send![class!(CAMediaTimingFunction), functionWithName: &*NSString::from_str("easeInEaseOut")];
            let _: () = msg_send![&animation, setTimingFunction: &*timing];
            let layer: Option<Retained<AnyObject>> = msg_send![view, layer];
            if let Some(layer) = layer {
                let _: () = msg_send![&layer, addAnimation: &*animation, forKey: &*NSString::from_str("bob")];
            }
        }
    }

    fn build_panel(mtm: MainThreadMarker, pane: Pane, own_app: bool, bundle: &Path) -> (Retained<NSPanel>, Retained<GuideView>) {
        let app_name = bundle.file_stem().unwrap_or_default().to_string_lossy();
        let language = crate::menu_i18n::read_language(crate::real_data_dir().as_deref());
        let copy = copy_for(language, pane, own_app, &app_name);
        let height = panel_height(copy.footnote.is_some());
        let bounds = rect(0.0, 0.0, PANEL_WIDTH, height);
        let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
            NSPanel::alloc(mtm),
            bounds,
            NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
            NSBackingStoreType::Buffered,
            false,
        );
        // SAFETY: 由 Retained 管理生命周期，关窗不再额外释放。
        unsafe { panel.setReleasedWhenClosed(false) };
        panel.setLevel(FLOATING_WINDOW_LEVEL);
        panel.setHidesOnDeactivate(false);
        panel.setOpaque(false);
        panel.setBackgroundColor(Some(&NSColor::clearColor()));
        panel.setHasShadow(true);
        panel.setCollectionBehavior(NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::FullScreenAuxiliary);

        let background = NSVisualEffectView::initWithFrame(NSVisualEffectView::alloc(mtm), bounds);
        background.setMaterial(NSVisualEffectMaterial::Popover);
        background.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
        background.setState(NSVisualEffectState::Active);
        background.setWantsLayer(true);
        // SAFETY: wantsLayer 之后 layer 是 CALayer；cornerCurve 自 10.15 起存在。
        unsafe {
            let layer: Option<Retained<AnyObject>> = msg_send![&background, layer];
            if let Some(layer) = layer {
                let _: () = msg_send![&layer, setCornerRadius: PANEL_RADIUS];
                let _: () = msg_send![&layer, setCornerCurve: &*NSString::from_str("continuous")];
                let _: () = msg_send![&layer, setMasksToBounds: true];
            }
        }

        // 指引：浮动箭头 + 一句话 + 关闭。
        let title_y = height - PADDING - TITLE_HEIGHT;
        let arrow = symbol(mtm, "arrow.up.circle.fill", &NSColor::controlAccentColor(), rect(PADDING + 2.0, title_y, 20.0, 20.0));
        if !reduce_motion() {
            bob(&arrow);
        }
        let title = label(
            mtm,
            &copy.title,
            // SAFETY: NSFontWeightSemibold 是 AppKit 导出的常量。
            &NSFont::systemFontOfSize_weight(13.0, unsafe { objc2_app_kit::NSFontWeightSemibold }),
            &NSColor::labelColor(),
            rect(PADDING + 30.0, title_y + 1.0, PANEL_WIDTH - 2.0 * PADDING - 60.0, 17.0),
        );

        // App 条目：照着系统列表里的一行来画，用户要抓的就是它。
        let row = rect(PADDING, title_y - 10.0 - ROW_HEIGHT, PANEL_WIDTH - 2.0 * PADDING, ROW_HEIGHT);
        let path = NSString::from_str(&bundle.to_string_lossy());
        let icon = NSWorkspace::sharedWorkspace().iconForFile(&path);
        icon.setSize(NSSize::new(ICON_SIZE, ICON_SIZE));
        let icon_view = NSImageView::imageViewWithImage(&icon, mtm);
        icon_view.setFrame(rect(row.origin.x + 8.0, row.origin.y + (ROW_HEIGHT - ICON_SIZE) / 2.0, ICON_SIZE, ICON_SIZE));
        let text_y = row.origin.y + (ROW_HEIGHT - 17.0) / 2.0;
        let name = label(mtm, &app_name, &NSFont::systemFontOfSize(13.0), &NSColor::labelColor(), rect(row.origin.x + 50.0, text_y, row.size.width - 150.0, 17.0));
        let right = row.origin.x + row.size.width;
        let grip = symbol(mtm, "line.3.horizontal", &NSColor::labelColor(), rect(right - 30.0, row.origin.y + 16.0, 16.0, 16.0));
        grip.setAlphaValue(0.45);
        let check = symbol(mtm, "checkmark.circle.fill", &NSColor::systemGreenColor(), rect(right - 32.0, row.origin.y + 14.0, 20.0, 20.0));
        let granted = label(mtm, copy.granted, &NSFont::systemFontOfSize(12.0), &NSColor::labelColor(), rect(right - 98.0, text_y, 60.0, 16.0));
        granted.setAlignment(NSTextAlignment::Right);
        granted.setAlphaValue(0.65);
        check.setHidden(true);
        granted.setHidden(true);

        let view = GuideView::new(
            mtm,
            bounds,
            GuideParts { app_url: NSURL::fileURLWithPath(&path), row, icon_view, name, grip, check, granted, hover: Cell::new(false) },
        );
        // SAFETY: NSView 自带的无障碍属性。
        unsafe {
            let _: () = msg_send![&view, setAccessibilityLabel: &*NSString::from_str(&copy.title)];
        }
        view.addSubview(&arrow);
        view.addSubview(&title);
        let parts = view.ivars();
        for part in [&**parts.icon_view as &NSView, &parts.name, &parts.grip, &parts.check, &parts.granted] {
            view.addSubview(part);
        }
        if let Some(footnote) = copy.footnote {
            let footnote = label(
                mtm,
                footnote,
                &NSFont::systemFontOfSize(11.0),
                &NSColor::labelColor(),
                rect(PADDING + 4.0, PADDING - 1.0, PANEL_WIDTH - 2.0 * PADDING - 8.0, FOOTNOTE_HEIGHT),
            );
            footnote.setAlphaValue(0.65);
            view.addSubview(&footnote);
        }
        if let Some(image) = NSImage::imageWithSystemSymbolName_accessibilityDescription(&NSString::from_str("xmark.circle.fill"), Some(&NSString::from_str(copy.close))) {
            // SAFETY: target 是上面的 GuideView，由父视图持有，且实现了 closeGuide:。
            let close = unsafe { NSButton::buttonWithImage_target_action(&image, Some(&view), Some(sel!(closeGuide:)), mtm) };
            close.setBordered(false);
            close.setContentTintColor(Some(&NSColor::labelColor()));
            close.setAlphaValue(0.45);
            close.setFrame(rect(PANEL_WIDTH - PADDING - 22.0, title_y - 1.0, 22.0, 22.0));
            view.addSubview(&close);
        }
        background.addSubview(&view);
        panel.setContentView(Some(&background));
        (panel, view)
    }

    struct GuideParts {
        app_url: Retained<NSURL>,
        row: NSRect,
        icon_view: Retained<NSImageView>,
        name: Retained<NSTextField>,
        grip: Retained<NSImageView>,
        check: Retained<NSImageView>,
        granted: Retained<NSTextField>,
        hover: Cell<bool>,
    }

    define_class!(
        // SAFETY: NSView 没有额外的子类化要求；本类不实现 Drop。
        #[unsafe(super(NSView))]
        #[thread_kind = MainThreadOnly]
        #[name = "NeoPermissionGuideView"]
        #[ivars = GuideParts]
        struct GuideView;

        impl GuideView {
            #[unsafe(method(acceptsFirstMouse:))]
            fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> bool {
                true
            }

            #[unsafe(method(mouseDownCanMoveWindow))]
            fn mouse_down_can_move_window(&self) -> bool {
                false
            }

            // 除关闭按钮外，图标、名字和空白处都算抓住整条。
            #[unsafe(method_id(hitTest:))]
            fn hit_test(&self, point: NSPoint) -> Option<Retained<NSView>> {
                // SAFETY: 调用 NSView 自己的 hitTest:。
                let hit: Option<Retained<NSView>> = unsafe { msg_send![super(self), hitTest: point] };
                hit.map(|view| if view.downcast_ref::<NSButton>().is_some() { view } else { Retained::into_super(self.retain()) })
            }

            #[unsafe(method(drawRect:))]
            fn draw_rect(&self, _dirty: NSRect) {
                let parts = self.ivars();
                let dragging = DRAGGING.load(Ordering::SeqCst);
                let inset = |r: NSRect, by: f64| rect(r.origin.x + by, r.origin.y + by, r.size.width - 2.0 * by, r.size.height - 2.0 * by);
                let row = NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(inset(parts.row, 0.5), ROW_RADIUS, ROW_RADIUS);
                let strength = if dragging { 0.03 } else if parts.hover.get() { 0.12 } else { 0.07 };
                muted(strength).setFill();
                row.fill();
                if dragging {
                    // 条目被拿走，原位留一个虚线空位。
                    let dash = [4.0, 4.0];
                    // SAFETY: pattern 指向两个有效的 CGFloat，数量一致。
                    unsafe { row.setLineDash_count_phase(dash.as_ptr(), 2, 0.0) };
                }
                muted(if dragging { 0.25 } else { 0.1 }).setStroke();
                row.stroke();
                let edge = NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(inset(self.bounds(), 0.5), PANEL_RADIUS - 0.5, PANEL_RADIUS - 0.5);
                muted(0.12).setStroke();
                edge.stroke();
            }

            #[unsafe(method(mouseEntered:))]
            fn mouse_entered(&self, _event: &NSEvent) {
                self.ivars().hover.set(true);
                NSCursor::openHandCursor().set();
                self.setNeedsDisplay(true);
            }

            #[unsafe(method(mouseExited:))]
            fn mouse_exited(&self, _event: &NSEvent) {
                self.ivars().hover.set(false);
                NSCursor::arrowCursor().set();
                self.setNeedsDisplay(true);
            }

            // 接住按下事件，后续的 mouseDragged: 才会发到这里。
            #[unsafe(method(mouseDown:))]
            fn mouse_down(&self, _event: &NSEvent) {}

            #[unsafe(method(mouseDragged:))]
            fn mouse_dragged(&self, event: &NSEvent) {
                if DRAGGING.load(Ordering::SeqCst) {
                    return;
                }
                let parts = self.ivars();
                let item = NSDraggingItem::initWithPasteboardWriter(NSDraggingItem::alloc(), ProtocolObject::from_ref(&*parts.app_url));
                let snapshot = self.row_snapshot();
                // SAFETY: contents 要求 NSImage 一类的图像对象。
                unsafe { item.setDraggingFrame_contents(parts.row, snapshot.as_deref().map(|image| image as &AnyObject)) };
                self.beginDraggingSessionWithItems_event_source(&NSArray::from_retained_slice(&[item]), event, ProtocolObject::from_ref(self));
                self.set_dragging(true);
            }

            #[unsafe(method(closeGuide:))]
            fn close_guide(&self, _sender: Option<&AnyObject>) {
                dismiss();
            }
        }

        unsafe impl NSObjectProtocol for GuideView {}

        unsafe impl NSDraggingSource for GuideView {
            #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
            fn operation_mask(&self, _session: &NSDraggingSession, _context: NSDraggingContext) -> NSDragOperation {
                NSDragOperation::Copy
            }

            #[unsafe(method(draggingSession:endedAtPoint:operation:))]
            fn drag_ended(&self, _session: &NSDraggingSession, _point: NSPoint, operation: NSDragOperation) {
                self.set_dragging(false);
                eprintln!("[permission_guide] drag ended accepted={}", operation != NSDragOperation::None);
            }
        }
    );

    impl GuideView {
        fn new(mtm: MainThreadMarker, frame: NSRect, parts: GuideParts) -> Retained<Self> {
            let row = parts.row;
            let this = Self::alloc(mtm).set_ivars(parts);
            // SAFETY: NSView 的指定初始化方法。
            let view: Retained<Self> = unsafe { msg_send![super(this), initWithFrame: frame] };
            // SAFETY: owner 就是持有该区域的视图本身，区域随视图一起释放。
            let area = unsafe {
                NSTrackingArea::initWithRect_options_owner_userInfo(
                    NSTrackingArea::alloc(),
                    row,
                    NSTrackingAreaOptions::MouseEnteredAndExited | NSTrackingAreaOptions::ActiveAlways,
                    Some(&view),
                    None,
                )
            };
            view.addTrackingArea(&area);
            view
        }

        /// 拖在手上的就是这一行的样子，而不是一个孤零零的图标。
        fn row_snapshot(&self) -> Option<Retained<NSImage>> {
            let row = self.ivars().row;
            let rep = self.bitmapImageRepForCachingDisplayInRect(row)?;
            self.cacheDisplayInRect_toBitmapImageRep(row, &rep);
            let image = NSImage::initWithSize(NSImage::alloc(), row.size);
            image.addRepresentation(&rep);
            Some(image)
        }

        fn set_dragging(&self, dragging: bool) {
            DRAGGING.store(dragging, Ordering::SeqCst);
            let parts = self.ivars();
            for part in [&**parts.icon_view as &NSView, &parts.name, &parts.grip] {
                part.setHidden(dragging);
            }
            // 浮条压在设置窗口上时，拖着的条目要能穿过它落进列表。
            if let Some(window) = self.window() {
                window.setIgnoresMouseEvents(dragging);
            }
            self.setNeedsDisplay(true);
        }

        fn show_granted(&self) {
            let parts = self.ivars();
            parts.grip.setHidden(true);
            parts.check.setHidden(false);
            parts.granted.setHidden(false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Rect = Rect { x: 0.0, y: 60.0, width: 1512.0, height: 880.0 };

    #[test]
    fn sits_below_the_settings_window_centered_on_the_list() {
        let settings = Rect { x: 300.0, y: 300.0, width: 760.0, height: 600.0 };
        assert_eq!(panel_origin(settings, SCREEN, 100.0), (300.0 + 230.0 + 265.0 - 220.0, 300.0 - 10.0 - 100.0));
    }

    #[test]
    fn moves_inside_when_there_is_no_room_below_and_never_leaves_the_screen() {
        let low = Rect { x: 1400.0, y: 80.0, width: 760.0, height: 600.0 };
        assert_eq!(panel_origin(low, SCREEN, 100.0), (1512.0 - 440.0, 90.0));
        let off_bottom_left = Rect { x: -900.0, y: -200.0, width: 760.0, height: 600.0 };
        assert_eq!(panel_origin(off_bottom_left, SCREEN, 100.0), (0.0, 60.0));
    }

    #[test]
    fn flips_window_server_coordinates() {
        let top_left = Rect { x: 10.0, y: 30.0, width: 700.0, height: 500.0 };
        assert_eq!(to_appkit(top_left, 982.0).y, 452.0);
    }

    #[test]
    fn own_bundle_is_the_outermost_app() {
        let exe = Path::new("/Applications/Agent Neo.app/Contents/Resources/scripts/Helper.app/Contents/MacOS/x");
        assert_eq!(enclosing_app_bundle(exe), Some(PathBuf::from("/Applications/Agent Neo.app")));
        assert_eq!(enclosing_app_bundle(Path::new("/tmp/target/debug/code-agent-tauri")), None);
    }

    #[test]
    fn only_existing_absolute_app_bundles_can_be_offered() {
        let dir = std::env::temp_dir().join(format!("neo-guide-{}", std::process::id()));
        let app = dir.join("Helper.app");
        std::fs::create_dir_all(&app).unwrap();
        assert_eq!(validate_app_path(&app.to_string_lossy()), Ok(app.clone()));
        for bad in [dir.to_string_lossy().as_ref(), "Helper.app", "/nope/Missing.app", ""] {
            assert!(validate_app_path(bad).is_err(), "{bad}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_neos_own_screen_grant_explains_the_follow_up_dialogs() {
        use crate::menu_i18n::Language::{En, Zh};
        let footnote = |language, pane, own| copy_for(language, pane, own, "Agent Neo").footnote;
        assert!(footnote(Zh, Pane::ScreenCapture, true).is_some_and(|text| text.contains("以后")));
        assert!(footnote(En, Pane::ScreenCapture, true).is_some_and(|text| text.contains("Later")));
        for (pane, own) in [(Pane::ScreenCapture, false), (Pane::Accessibility, true), (Pane::Accessibility, false)] {
            assert_eq!(footnote(Zh, pane, own), None);
        }
        assert!(copy_for(Zh, Pane::Accessibility, true, "Agent Neo").title.contains("Agent Neo"));
        assert_eq!(Pane::parse("filesAndFolders"), None);
    }
}
