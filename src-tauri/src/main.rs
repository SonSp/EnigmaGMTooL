// EnigmaGMTooL — 通用 enigma（重返未来:1999 私服端）启动器
//
// 设计要点（性能相关，勿改坏）：
// 1. 所有 tauri command 一律 async + spawn_blocking —— 同步 command 会跑在主线程，卡死 UI。
// 2. 端口扫描只跑一次 netstat 并缓存 ~1.2s，不逐端口起进程。
// 3. 进程名查询按 PID 缓存（30s TTL），且只对「正在监听」的端口查。
// 4. 长耗时操作（等端口就绪）期间不持有 runtime 锁。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backup;
mod db;
mod dex;
mod gm;
mod pools;
mod server;
mod state;

use std::{fs, path::PathBuf, process::Command, sync::Mutex};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State,
};

use backup::{
    auto_backup, backup_create, backup_delete_sync, backup_dir, backup_list_sync,
    backup_preview_sync, backup_restore_sync, BackupMeta,
};
use db::{equip_delete_sync, equip_set_sync, inv_sync, send_mail_sync, Inventory, MailLine};
use dex::{
    data_dir, dex_chapter_sync, dex_chars_sync, dex_items_sync, dex_psy_sync, dex_skins_sync,
    dex_stage_sync, DexChapter, DexChar, DexItem, DexPsy, DexSkin, DexStage,
};
use gm::{
    gm_batch_sync, gm_exec_sync, gm_help_sync, http_get_json, muip_base_and_token, BatchResult,
};
use pools::{pools_catalog_sync, pools_get_sync, pools_save_sync, PoolEntry, PoolsConfig};
use server::{
    launch_game_sync, ports_of, probe_inner, restart_sync, scan_listening, start_sync, status_sync,
    stop_sync, tail_sync,
};
use state::{
    exe_dir, load_presets, load_settings, no_window, persist_presets, persist_settings, settings_of,
    stamp_name, AppState, CartPreset, Probe, Runtime, Settings, Status,
};

type CmdResult<T> = Result<T, String>;

/// 把同步/阻塞逻辑丢到阻塞线程池，绝不占用主线程
async fn blocking<T, F>(f: F) -> CmdResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> CmdResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("内部任务失败: {e}"))?
}

#[tauri::command]
async fn get_settings(state: State<'_, AppState>) -> CmdResult<Settings> {
    Ok(state.settings.lock().unwrap_or_else(|e| e.into_inner()).clone())
}

#[tauri::command]
async fn save_settings(state: State<'_, AppState>, settings: Settings) -> CmdResult<()> {
    let clean = Settings {
        server_dir: settings.server_dir.trim().to_string(),
        client_dir: settings.client_dir.trim().to_string(),
        keep_logs: settings.keep_logs.max(1),
        player_uid: settings.player_uid.trim().to_string(),
        auto_backup: settings.auto_backup,
        keep_backups: settings.keep_backups.clamp(1, 200),
        keep_pinned: settings.keep_pinned.clamp(5, 500),
        backup_on_stop: settings.backup_on_stop,
    };
    persist_settings(&clean)?;
    {
        let mut guard = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        *guard = clean;
    }
    Ok(())
}

#[tauri::command]
async fn pick_dir(prompt: String) -> CmdResult<Option<String>> {
    blocking(move || {
        Ok(rfd::FileDialog::new()
            .set_title(&prompt)
            .pick_folder()
            .map(|p| p.display().to_string()))
    })
    .await
}

#[tauri::command]
async fn probe(app: AppHandle) -> CmdResult<Probe> {
    blocking(move || {
        let settings = settings_of(&app);
        Ok(probe_inner(&settings))
    })
    .await
}

#[tauri::command]
async fn status(app: AppHandle) -> CmdResult<Status> {
    blocking(move || Ok(status_sync(&app))).await
}

#[tauri::command]
async fn start_server(app: AppHandle) -> CmdResult<String> {
    blocking(move || start_sync(&app)).await
}

#[tauri::command]
async fn stop_server(app: AppHandle) -> CmdResult<Option<String>> {
    blocking(move || stop_sync(&app)).await
}

#[tauri::command]
async fn restart_server(app: AppHandle) -> CmdResult<String> {
    blocking(move || restart_sync(&app)).await
}

#[tauri::command]
async fn hide_to_tray(app: AppHandle) -> CmdResult<()> {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    Ok(())
}

#[tauri::command]
async fn app_exit(app: AppHandle, stop: bool) -> CmdResult<()> {
    if stop {
        let app_clone = app.clone();
        let _ = blocking(move || {
            let _ = stop_sync(&app_clone);
            Ok(())
        })
        .await;
    }
    app.exit(0);
    Ok(())
}

#[tauri::command]
async fn log_tail(app: AppHandle, which: String, lines: usize) -> CmdResult<String> {
    blocking(move || Ok(tail_sync(&app, &which, lines))).await
}

#[tauri::command]
async fn launch_game(app: AppHandle) -> CmdResult<String> {
    blocking(move || launch_game_sync(&app)).await
}

// ── M2a：GM 面板用到的只读目录 + 命令执行 ──

#[tauri::command]
async fn gm_online(app: AppHandle) -> CmdResult<serde_json::Value> {
    blocking(move || http_get_json(&app, "/api/players")).await
}

#[tauri::command]
async fn gm_dungeons(app: AppHandle) -> CmdResult<serde_json::Value> {
    blocking(move || http_get_json(&app, "/api/dungeons")).await
}

#[tauri::command]
async fn gm_materials(
    app: AppHandle,
    kind: Option<i32>,
    q: Option<String>,
    player_uid: Option<i64>,
    unowned_only: Option<bool>,
) -> CmdResult<serde_json::Value> {
    blocking(move || {
        // 注意：enigma 的 material_catalog 在未指定 type 时只返回 types、items 为空，
        // 所以这里必须给一个默认 type（1 = item）。
        let k = kind.unwrap_or(1);
        let mut path = format!("/api/materials?limit=1000&type={k}");
        if let Some(u) = player_uid {
            path.push_str(&format!("&player_uid={u}"));
        }
        if let Some(true) = unowned_only {
            path.push_str("&unowned_only=true");
        }
        if let Some(text) = q {
            let t = text.trim();
            if !t.is_empty() {
                let enc: String = t
                    .chars()
                    .map(|c| {
                        if c.is_ascii_alphanumeric() {
                            c.to_string()
                        } else {
                            let mut b = [0u8; 4];
                            c.encode_utf8(&mut b)
                                .bytes()
                                .map(|x| format!("%{x:02X}"))
                                .collect()
                        }
                    })
                    .collect();
                path.push_str(&format!("&q={enc}"));
            }
        }
        http_get_json(&app, &path)
    })
    .await
}

#[tauri::command]
async fn gm_heroes(app: AppHandle, player_uid: i64) -> CmdResult<serde_json::Value> {
    blocking(move || {
        let (_base, token) = muip_base_and_token(&app)?;
        let t: String = token
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() {
                    c.to_string()
                } else {
                    let mut b = [0u8; 4];
                    c.encode_utf8(&mut b)
                        .bytes()
                        .map(|x| format!("%{x:02X}"))
                        .collect()
                }
            })
            .collect();
        http_get_json(&app, &format!("/api/heroes?token={t}&player_uid={player_uid}"))
    })
    .await
}

#[tauri::command]
async fn gm_exec(
    app: AppHandle,
    player_uid: String,
    command: String,
) -> CmdResult<serde_json::Value> {
    blocking(move || {
        auto_backup(&app, "GM 操作前")?;
        gm_exec_sync(&app, &player_uid, &command)
    })
    .await
}

/// 批量执行（逐条顺序发送，返回每条结果）
#[tauri::command]
async fn gm_batch(
    app: AppHandle,
    player_uid: String,
    commands: Vec<String>,
) -> CmdResult<Vec<BatchResult>> {
    blocking(move || Ok(gm_batch_sync(&app, &player_uid, &commands))).await
}

#[tauri::command]
async fn gm_help(app: AppHandle) -> CmdResult<serde_json::Value> {
    blocking(move || gm_help_sync(&app)).await
}

#[tauri::command]
async fn presets_list() -> CmdResult<Vec<CartPreset>> {
    blocking(|| Ok(load_presets())).await
}

#[tauri::command]
async fn presets_save(presets: Vec<CartPreset>) -> CmdResult<()> {
    blocking(move || persist_presets(&presets)).await
}

// ── 图鉴数据 ──

#[tauri::command]
async fn dex_items() -> CmdResult<Vec<DexItem>> {
    blocking(dex_items_sync).await
}

#[tauri::command]
async fn dex_characters() -> CmdResult<Vec<DexChar>> {
    blocking(dex_chars_sync).await
}

#[tauri::command]
async fn dex_skins() -> CmdResult<Vec<DexSkin>> {
    blocking(dex_skins_sync).await
}

#[tauri::command]
async fn dex_psycubes() -> CmdResult<Vec<DexPsy>> {
    blocking(dex_psy_sync).await
}

#[tauri::command]
async fn dex_chapters() -> CmdResult<Vec<DexChapter>> {
    blocking(dex_chapter_sync).await
}

#[tauri::command]
async fn dex_stages() -> CmdResult<Vec<DexStage>> {
    blocking(dex_stage_sync).await
}

#[tauri::command]
async fn dex_data_dir() -> CmdResult<String> {
    Ok(data_dir().display().to_string())
}

// ── 卡池与存档备份 ──

#[tauri::command]
async fn pools_catalog() -> CmdResult<Vec<PoolEntry>> {
    blocking(pools_catalog_sync).await
}

#[tauri::command]
async fn pools_get(app: AppHandle) -> CmdResult<PoolsConfig> {
    blocking(move || pools_get_sync(&app)).await
}

#[tauri::command]
async fn pools_save(app: AppHandle, ids: Vec<i32>) -> CmdResult<String> {
    blocking(move || pools_save_sync(&app, ids)).await
}

#[tauri::command]
async fn backup_now(app: AppHandle, note: String) -> CmdResult<BackupMeta> {
    blocking(move || backup_create(&app, &note)).await
}

#[tauri::command]
async fn backup_list(app: AppHandle) -> CmdResult<Vec<BackupMeta>> {
    blocking(move || backup_list_sync(&app)).await
}

#[tauri::command]
async fn backup_restore(app: AppHandle, file: String) -> CmdResult<String> {
    blocking(move || backup_restore_sync(&app, &file)).await
}

#[tauri::command]
async fn backup_delete(app: AppHandle, file: String) -> CmdResult<()> {
    blocking(move || backup_delete_sync(&app, &file)).await
}

#[tauri::command]
async fn backup_preview(app: AppHandle, file: String) -> CmdResult<BackupMeta> {
    blocking(move || backup_preview_sync(&app, &file)).await
}

#[tauri::command]
async fn backup_dir_path() -> CmdResult<String> {
    Ok(backup_dir().display().to_string())
}

/// 前端渲染异常落盘，方便用户反馈问题
#[tauri::command]
async fn log_ui_crash(text: String) -> CmdResult<()> {
    let dir = exe_dir().join("logs");
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("ui-crash.log");
    let line = format!("===== {} =====\n{}\n", stamp_name(), text);
    let _ = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .and_then(|mut f| {
            use std::io::Write as _;
            f.write_all(line.as_bytes())
        });
    Ok(())
}

// ── 库存读取 / 邮件发放 ──

#[tauri::command]
async fn equip_delete(app: AppHandle, uid: i64, player_uid: i64) -> CmdResult<()> {
    blocking(move || {
        auto_backup(&app, "删除心相前")?;
        equip_delete_sync(&app, uid, player_uid)
    })
    .await
}

#[tauri::command]
async fn equip_set(
    app: AppHandle,
    uid: i64,
    player_uid: i64,
    level: i32,
    break_lv: i32,
    refine_lv: i32,
) -> CmdResult<()> {
    blocking(move || {
        auto_backup(&app, "改心相数值前")?;
        equip_set_sync(&app, uid, player_uid, level, break_lv, refine_lv)
    })
    .await
}

#[tauri::command]
async fn inventory(app: AppHandle, player_uid: i64) -> CmdResult<Inventory> {
    blocking(move || inv_sync(&app, player_uid)).await
}

#[tauri::command]
async fn send_mail(
    app: AppHandle,
    player_uid: i64,
    title: String,
    content: String,
    lines: Vec<MailLine>,
) -> CmdResult<i64> {
    blocking(move || send_mail_sync(&app, player_uid, &title, &content, &lines)).await
}

#[tauri::command]
async fn open_path(path: String) -> CmdResult<()> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("路径不存在: {path}"));
    }
    let mut cmd = Command::new("explorer");
    cmd.arg(&path);
    let _ = no_window(&mut cmd).spawn();
    Ok(())
}

#[tauri::command]
async fn open_url(url: String) -> CmdResult<()> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://"))
        || trimmed
            .chars()
            .any(|c| c.is_control() || matches!(c, '&' | '|' | '^' | '%' | '"' | '<' | '>'))
    {
        return Err("不支持的 URL 格式".into());
    }
    let mut cmd = Command::new("cmd");
    cmd.args(["/C", "start", "", trimmed]);
    let _ = no_window(&mut cmd).spawn();
    Ok(())
}

fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn main() {
    let settings = load_settings();
    tauri::Builder::default()
        .manage(AppState {
            runtime: Mutex::new(Runtime::default()),
            settings: Mutex::new(settings),
        })
        .setup(|app| {
            let _ = app
                .asset_protocol_scope()
                .allow_directory(data_dir(), true);

            let show_item = MenuItem::with_id(app, "show", "显示主窗口 / Show", true, None::<&str>)?;
            let stop_quit_item = MenuItem::with_id(
                app,
                "stop_quit",
                "停止服务端并退出 / Stop & Quit",
                true,
                None::<&str>,
            )?;
            let quit_only_item = MenuItem::with_id(
                app,
                "quit_only",
                "仅退出启动器 / Quit Launcher",
                true,
                None::<&str>,
            )?;
            let menu = Menu::with_items(app, &[&show_item, &stop_quit_item, &quit_only_item])?;

            let mut tray = TrayIconBuilder::new()
                .tooltip("EnigmaGMTooL")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "stop_quit" => {
                        let app_handle = app.clone();
                        std::thread::spawn(move || {
                            let _ = stop_sync(&app_handle);
                            app_handle.exit(0);
                        });
                    }
                    "quit_only" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon().cloned() {
                tray = tray.icon(icon);
            }
            let _ = tray.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let has_managed = app
                    .try_state::<AppState>()
                    .map(|state| {
                        let rt = state.runtime.lock().unwrap_or_else(|e| e.into_inner());
                        !rt.children.is_empty()
                    })
                    .unwrap_or(false);
                let ports = ports_of(&settings_of(app));
                let listening = scan_listening();
                let any_port = [ports.sdk, ports.game, ports.muip, ports.gm]
                    .iter()
                    .any(|p| listening.contains_key(p));
                if has_managed || any_port {
                    api.prevent_close();
                    let _ = window.emit("close-requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            pick_dir,
            probe,
            status,
            start_server,
            stop_server,
            restart_server,
            hide_to_tray,
            app_exit,
            log_tail,
            launch_game,
            open_path,
            open_url,
            gm_online,
            gm_dungeons,
            gm_materials,
            gm_heroes,
            gm_exec,
            gm_batch,
            gm_help,
            presets_list,
            presets_save,
            dex_items,
            dex_characters,
            dex_skins,
            dex_psycubes,
            pools_catalog,
            pools_get,
            pools_save,
            backup_now,
            backup_list,
            backup_restore,
            backup_delete,
            backup_preview,
            backup_dir_path,
            dex_stages,
            dex_chapters,
            dex_data_dir,
            log_ui_crash,
            inventory,
            equip_delete,
            equip_set,
            send_mail
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
