//! 授权引导浮条：打开系统设置的权限页，并在它的窗口下方放一条小浮窗，用户把 App 图标拖进列表就能授权，
//! 不用再点「+」去找 App。
//!
//! 做法（参考 MIT 的 PermissionFlow，思路自写）：深链打开权限页 → CGWindowList 读系统设置窗口位置（不需要任何权限）
//! → 不抢焦点的 NSPanel 跟随 → 以 .app 文件 URL 作为拖拽源。授权本身仍由用户在系统界面里完成，这里不绕过任何东西。
//!
//! 两种授权对象：Neo 主程序（`app_path = None`，本模块自己查到授权后收起），以及电脑控制助手
//! （宿主传 helper 的 .app 路径；只有宿主读得到 helper 的授权状态，由宿主调 `hide`）。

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
const PANEL_HEIGHT: f64 = 88.0;
const PANEL_GAP: f64 = 10.0;
/// 系统设置左侧边栏的大致宽度：浮条对着右边的列表居中，不对着整个窗口居中。
const SETTINGS_SIDEBAR_WIDTH: f64 = 230.0;

/// 浮条位置（AppKit 坐标，原点左下）：优先贴在设置窗口下方；下方放不下就压在窗口底部以内。
fn panel_origin(settings: Rect, visible: Rect) -> (f64, f64) {
    let sidebar = SETTINGS_SIDEBAR_WIDTH.min(settings.width / 2.0);
    let list_center = settings.x + sidebar + (settings.width - sidebar) / 2.0;
    let max_x = (visible.x + visible.width - PANEL_WIDTH).max(visible.x);
    let x = (list_center - PANEL_WIDTH / 2.0).clamp(visible.x, max_x);
    let below = settings.y - PANEL_GAP - PANEL_HEIGHT;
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
    title: &'static str,
    detail: &'static str,
    close: &'static str,
}

fn copy_for(language: crate::menu_i18n::Language, pane: Pane, own_app: bool) -> GuideCopy {
    use crate::menu_i18n::Language::{En, Zh};
    let dialogs_follow = own_app && pane == Pane::ScreenCapture;
    match language {
        Zh => GuideCopy {
            title: "把左边的图标拖到上面的列表里",
            detail: if dialogs_follow {
                "系统问要不要退出时选「以后」，再问能否录屏时选「允许」。"
            } else {
                "拖进去后，确认它右边的开关是打开的。"
            },
            close: "关闭",
        },
        En => GuideCopy {
            title: "Drag the icon on the left into the list above",
            detail: if dialogs_follow {
                "If macOS asks to quit, choose Later. If it asks about recording, choose Allow."
            } else {
                "Then check that the switch next to it is on."
            },
            close: "Close",
        },
    }
}

pub use imp::{hide, init, show};

mod imp {
    use super::{copy_for, enclosing_app_bundle, panel_origin, to_appkit, validate_app_path, Pane, Rect, PANEL_HEIGHT, PANEL_WIDTH};
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::{AnyObject, ProtocolObject};
    use objc2::{define_class, msg_send, sel, AllocAnyThread, DefinedClass, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{
        NSBackingStoreType, NSButton, NSColor, NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession,
        NSDraggingSource, NSEvent, NSFont, NSImage, NSImageView, NSPanel, NSRunningApplication, NSScreen, NSTextField,
        NSView, NSVisualEffectBlendingMode, NSVisualEffectMaterial, NSVisualEffectState, NSVisualEffectView,
        NSWindowCollectionBehavior, NSWindowStyleMask, NSWorkspace,
    };
    use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString, NSURL};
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
    const ICON_SIZE: f64 = 64.0;

    static APP: OnceLock<AppHandle> = OnceLock::new();
    /// 每次 show / hide 加一；旧的跟随线程发现不是自己这一代就退出，保证同时只有一条浮条。
    static GENERATION: AtomicU64 = AtomicU64::new(0);
    static DRAGGING: AtomicBool = AtomicBool::new(false);

    thread_local! {
        static PANEL: RefCell<Option<(u64, Retained<NSPanel>)>> = const { RefCell::new(None) };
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

    pub fn hide() {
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
            if own_app && last_check.elapsed() >= GRANT_CHECK_INTERVAL {
                last_check = Instant::now();
                if own_app_granted(pane) {
                    if pane == Pane::ScreenCapture {
                        trigger_direct_capture_prompt();
                    }
                    break;
                }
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
            if let Some((_, panel)) = PANEL.with_borrow_mut(Option::take) {
                panel.orderOut(None);
            }
        });
    }

    fn place_panel(generation: u64, pane: Pane, own_app: bool, bundle: PathBuf, frame: Option<Rect>) {
        on_main(move |mtm| {
            if !current(generation) {
                return;
            }
            let dragging = DRAGGING.load(Ordering::SeqCst);
            let existing = PANEL.with_borrow(|slot| slot.as_ref().filter(|(owner, _)| *owner == generation).map(|(_, panel)| panel.clone()));
            let panel = existing.unwrap_or_else(|| {
                let panel = build_panel(mtm, pane, own_app, &bundle);
                if let Some((_, old)) = PANEL.with_borrow_mut(|slot| slot.replace((generation, panel.clone()))) {
                    old.orderOut(None);
                }
                panel
            });
            // 拖动途中浮条变淡并让出鼠标：压在设置窗口上时，图标要能穿过它落进列表。
            panel.setAlphaValue(if dragging { 0.5 } else { 1.0 });
            panel.setIgnoresMouseEvents(dragging);
            if dragging {
                return;
            }
            let settings_in_front = NSWorkspace::sharedWorkspace()
                .frontmostApplication()
                .and_then(|app| app.bundleIdentifier())
                .is_some_and(|id| id.to_string() == SETTINGS_BUNDLE_ID);
            let target = frame.filter(|_| settings_in_front).and_then(|frame| locate(mtm, frame));
            let Some((x, y)) = target else {
                panel.orderOut(None);
                return;
            };
            panel.setFrameOrigin(NSPoint::new(x, y));
            // 系统图标是异步加载的，首帧可能只有占位框；跟随时重画，图标一到就换上。
            if let Some(content) = panel.contentView() {
                content.subviews().iter().for_each(|view| view.setNeedsDisplay(true));
            }
            if !panel.isVisible() {
                panel.orderFrontRegardless();
            }
        });
    }

    fn locate(mtm: MainThreadMarker, frame: Rect) -> Option<(f64, f64)> {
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
        Some(panel_origin(settings, visible))
    }

    fn rect(x: f64, y: f64, width: f64, height: f64) -> NSRect {
        NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
    }

    fn label(mtm: MainThreadMarker, text: &str, font: &NSFont, color: &NSColor, frame: NSRect) -> Retained<NSTextField> {
        let field = NSTextField::wrappingLabelWithString(&NSString::from_str(text), mtm);
        field.setSelectable(false);
        field.setFont(Some(font));
        field.setTextColor(Some(color));
        field.setFrame(frame);
        field
    }

    fn build_panel(mtm: MainThreadMarker, pane: Pane, own_app: bool, bundle: &Path) -> Retained<NSPanel> {
        let copy = copy_for(crate::menu_i18n::read_language(crate::real_data_dir().as_deref()), pane, own_app);
        let bounds = rect(0.0, 0.0, PANEL_WIDTH, PANEL_HEIGHT);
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
        // SAFETY: wantsLayer 之后 layer 是 CALayer，以下两个属性自 10.5 起存在。
        unsafe {
            let layer: Option<Retained<AnyObject>> = msg_send![&background, layer];
            if let Some(layer) = layer {
                let _: () = msg_send![&layer, setCornerRadius: 16.0f64];
                let _: () = msg_send![&layer, setMasksToBounds: true];
            }
        }

        let path = NSString::from_str(&bundle.to_string_lossy());
        let icon = NSWorkspace::sharedWorkspace().iconForFile(&path);
        let icon_frame = rect(14.0, (PANEL_HEIGHT - ICON_SIZE) / 2.0, ICON_SIZE, ICON_SIZE);
        icon.setSize(icon_frame.size);
        let icon_view = NSImageView::imageViewWithImage(&icon, mtm);
        icon_view.setFrame(icon_frame);
        background.addSubview(&icon_view);

        let text_x = icon_frame.origin.x + ICON_SIZE + 10.0;
        let text_width = PANEL_WIDTH - text_x - 40.0;
        background.addSubview(&label(mtm, copy.title, &NSFont::boldSystemFontOfSize(14.0), &NSColor::labelColor(), rect(text_x, 50.0, text_width, 20.0)));
        background.addSubview(&label(mtm, copy.detail, &NSFont::systemFontOfSize(12.0), &NSColor::secondaryLabelColor(), rect(text_x, 14.0, text_width, 32.0)));

        // 透明拖拽层盖住整条（图标和文字都能拖），关闭按钮再放到它上面。
        let drag = DragSourceView::new(mtm, bounds, NSURL::fileURLWithPath(&path), icon, icon_frame);
        // SAFETY: NSView 自带的无障碍属性。
        unsafe { let _: () = msg_send![&drag, setAccessibilityLabel: &*NSString::from_str(copy.title)]; }
        background.addSubview(&drag);
        // SAFETY: target 是上面的 DragSourceView，由父视图持有，且实现了 closeGuide:。
        let close = unsafe { NSButton::buttonWithTitle_target_action(&NSString::from_str("✕"), Some(&drag), Some(sel!(closeGuide:)), mtm) };
        close.setBordered(false);
        close.setFrame(rect(PANEL_WIDTH - 34.0, PANEL_HEIGHT - 32.0, 24.0, 24.0));
        // SAFETY: 同上。
        unsafe { let _: () = msg_send![&close, setAccessibilityLabel: &*NSString::from_str(copy.close)]; }
        background.addSubview(&close);

        panel.setContentView(Some(&background));
        panel
    }

    struct DragSource {
        app_url: Retained<NSURL>,
        icon: Retained<NSImage>,
        icon_frame: NSRect,
    }

    define_class!(
        // SAFETY: NSView 没有额外的子类化要求；本类不实现 Drop。
        #[unsafe(super(NSView))]
        #[thread_kind = MainThreadOnly]
        #[name = "NeoPermissionDragSourceView"]
        #[ivars = DragSource]
        struct DragSourceView;

        impl DragSourceView {
            #[unsafe(method(acceptsFirstMouse:))]
            fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> bool {
                true
            }

            #[unsafe(method(mouseDownCanMoveWindow))]
            fn mouse_down_can_move_window(&self) -> bool {
                false
            }

            // 接住按下事件，后续的 mouseDragged: 才会发到这里。
            #[unsafe(method(mouseDown:))]
            fn mouse_down(&self, _event: &NSEvent) {}

            #[unsafe(method(mouseDragged:))]
            fn mouse_dragged(&self, event: &NSEvent) {
                if DRAGGING.swap(true, Ordering::SeqCst) {
                    return;
                }
                let source = self.ivars();
                let item = NSDraggingItem::initWithPasteboardWriter(NSDraggingItem::alloc(), ProtocolObject::from_ref(&*source.app_url));
                // SAFETY: contents 要求 NSImage 一类的图像对象。
                unsafe { item.setDraggingFrame_contents(source.icon_frame, Some(&source.icon)) };
                self.beginDraggingSessionWithItems_event_source(&NSArray::from_retained_slice(&[item]), event, ProtocolObject::from_ref(self));
            }

            #[unsafe(method(closeGuide:))]
            fn close_guide(&self, _sender: Option<&AnyObject>) {
                hide();
            }
        }

        unsafe impl NSObjectProtocol for DragSourceView {}

        unsafe impl NSDraggingSource for DragSourceView {
            #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
            fn operation_mask(&self, _session: &NSDraggingSession, _context: NSDraggingContext) -> NSDragOperation {
                NSDragOperation::Copy
            }

            #[unsafe(method(draggingSession:endedAtPoint:operation:))]
            fn drag_ended(&self, _session: &NSDraggingSession, _point: NSPoint, operation: NSDragOperation) {
                DRAGGING.store(false, Ordering::SeqCst);
                eprintln!("[permission_guide] drag ended accepted={}", operation != NSDragOperation::None);
            }
        }
    );

    impl DragSourceView {
        fn new(mtm: MainThreadMarker, frame: NSRect, app_url: Retained<NSURL>, icon: Retained<NSImage>, icon_frame: NSRect) -> Retained<Self> {
            let this = Self::alloc(mtm).set_ivars(DragSource { app_url, icon, icon_frame });
            // SAFETY: NSView 的指定初始化方法。
            unsafe { msg_send![super(this), initWithFrame: frame] }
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
        assert_eq!(panel_origin(settings, SCREEN), (300.0 + 230.0 + 265.0 - 220.0, 300.0 - 10.0 - 88.0));
    }

    #[test]
    fn moves_inside_when_there_is_no_room_below_and_never_leaves_the_screen() {
        let low = Rect { x: 1400.0, y: 80.0, width: 760.0, height: 600.0 };
        assert_eq!(panel_origin(low, SCREEN), (1512.0 - 440.0, 90.0));
        let off_bottom_left = Rect { x: -900.0, y: -200.0, width: 760.0, height: 600.0 };
        assert_eq!(panel_origin(off_bottom_left, SCREEN), (0.0, 60.0));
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
        use crate::menu_i18n::Language;
        assert!(copy_for(Language::Zh, Pane::ScreenCapture, true).detail.contains("以后"));
        assert!(copy_for(Language::En, Pane::ScreenCapture, true).detail.contains("Later"));
        for (pane, own) in [(Pane::ScreenCapture, false), (Pane::Accessibility, true), (Pane::Accessibility, false)] {
            assert!(copy_for(Language::Zh, pane, own).detail.contains("开关"));
        }
        assert_eq!(Pane::parse("filesAndFolders"), None);
    }
}
