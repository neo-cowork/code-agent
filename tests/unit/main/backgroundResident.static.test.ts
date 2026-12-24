import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (name: string) => fs.readFileSync(path.join(process.cwd(), 'src-tauri/src', name), 'utf8');
const main = read('main.rs');
function between(start: string, end: string): string {
  const from = main.indexOf(start);
  const to = main.indexOf(end, from + start.length);
  expect(from, start).toBeGreaterThan(-1);
  expect(to, end).toBeGreaterThan(from);
  return main.slice(from, to);
}

describe('scheduled-only shell residency and explicit complete quit', () => {
  it('protects every post_unc caller with bundle selection and an Objective-C exception boundary', () => {
    const native = read('native_notification.rs');
    const start = native.indexOf('pub fn post_unc(');
    const end = native.indexOf('fn post_unc_with_session(', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const post = native.slice(start, end);
    expect(post).toContain('std::env::current_exe()');
    expect(post).toContain('exe_is_in_app_bundle(&exe)');
    expect(post).toContain('.unwrap_or(false)');
    expect(post).toMatch(/if decide_backend\(in_app_bundle, true\) != NotificationBackend::Unc\s*\{\s*return Err\(/);
    const guardAt = post.indexOf('decide_backend(');
    const catchAt = post.indexOf('objc2::exception::catch(');
    const sendAt = post.indexOf('post_unc_with_session(');
    expect(guardAt).toBeGreaterThan(-1);
    expect(catchAt).toBeGreaterThan(guardAt);
    expect(sendAt).toBeGreaterThan(catchAt);
    expect(post).toMatch(/objc2::exception::catch\(std::panic::AssertUnwindSafe\(\|\|\s*\{\s*post_unc_with_session\(/);
    expect(post).toMatch(/\.unwrap_or_else\(\|_\| Err\(/);
  });

  it('wires full_quit below quit_app in the tray and app menu with translated labels', () => {
    const tray = between('fn setup_tray(', 'fn request_main_window_focus(');
    expect(tray).toMatch(/\.text\("quit_app", labels\.quit\)\s*\.text\("full_quit", labels\.full_quit\)/);
    const appMenu = between('fn setup_app_menu(', 'let edit_submenu');
    expect(appMenu).toMatch(/"quit_app"[\s\S]*"full_quit", labels\.full_quit/);
    expect(read('menu_i18n.rs')).toContain('"full_quit" => labels.full_quit');
  });

  it('full_quit MenuEvent calls the shared stop sequence without a dialog or guard request', () => {
    const handler = between('RunEvent::MenuEvent(event) if event.id().as_ref() == "full_quit"', 'RunEvent::MenuEvent(event) if event.id().as_ref() == "quit_app"');
    expect(handler).toContain('execute_quit_exit_plan(');
    expect(handler).toContain('quit_guard::QuitAnswerAction::Quit');
    expect(handler).toContain('QuitFlowOrigin::TauriExit');
    for (const forbidden of ['show_quit_confirm_dialog', 'begin_request', 'query_quit_guard']) {
      expect(handler).not.toContain(forbidden);
    }
    const dialog = between('fn show_quit_confirm_dialog<', 'fn execute_quit_exit_plan<');
    expect(dialog).toContain('background_resident::handle_quit_dialog_answer(');
    expect(dialog).not.toMatch(/allow_exit|app\.exit|set_background_continue|post_quit_intent|arm_background_continue_detach/);
    const helper = between('fn execute_quit_exit_plan<', 'static MAC_QUIT_GUARD_APP:');
    expect(helper).toContain('post_quit_intent(');
    expect(helper).toMatch(/\) \{\s*hide_windows_for_stop_wait\(&app\);/);
    expect(helper.indexOf('hide_windows_for_stop_wait(&app)')).toBeLessThan(helper.indexOf('post_quit_intent('));
    expect(helper).toMatch(/else if !quit_guard::post_quit_intent\([\s\S]*?else if plan\.cleanup_server \{[^}]*coordinator\.set_stop_intent_landed\(\);/);
    expect(helper.indexOf('post_quit_intent(')).toBeLessThan(helper.indexOf('allow_exit()'));
    expect(helper).toContain('app.exit(0)');
    expect(helper).toContain('cleanup_server(&app)');
    expect(helper).toContain('reply_to_mac_application_terminate(&app, true)');
    expect(helper).not.toContain('show_quit_confirm_dialog');
  });

  it('HideToBackground in spawn_quit_guard_flow keeps the shell alive and cancels macOS terminate', () => {
    const flow = between('fn spawn_quit_guard_flow<', 'fn show_quit_confirm_dialog<');
    const arm = flow.slice(flow.indexOf('quit_guard::QuitDecision::HideToBackground'), flow.indexOf('quit_guard::QuitDecision::Confirm'));
    expect(arm).toContain('background_resident::hide_to_background(&app, &coordinator, origin, language, hint_poster)');
    for (const forbidden of ['allow_exit', 'app.exit', 'cleanup_server', 'set_background_continue', 'show_quit_confirm_dialog']) {
      expect(arm).not.toContain(forbidden);
    }
    const resident = read('background_resident.rs').split('#[cfg(test)]')[0];
    const hide = resident.slice(resident.indexOf('pub(crate) fn hide_to_background<'), resident.indexOf('/// Quit-dialog answer handling'));
    expect(hide).toContain('minimize_and_hint(app, language, poster)');
    expect(hide).toContain('coordinator.finish()');
    expect(hide).toContain('reply_to_mac_application_terminate(app, false)');
    // dialog 后台继续与 scheduled-only 共用同一个收起函数
    expect(resident).toMatch(/BackgroundContinue => \{\s*hide_to_background\(/);
    expect(resident).toContain('app.webview_windows().values()');
    expect(resident).toContain('window.minimize()');
    expect(resident).toContain('crate::real_data_dir()');
    expect(resident).toContain('crate::native_notification::post_unc(');
    expect(resident.slice(0, resident.indexOf('QuitAnswerAction::Quit =>'))).not.toMatch(/allow_exit|app\.exit|cleanup_server/);
  });
});
