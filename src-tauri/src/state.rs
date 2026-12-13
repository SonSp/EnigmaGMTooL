use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Child, Command},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};

pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub(crate) const SERVER_EXES: [&str; 3] = ["sdkserver.exe", "gameserver.exe", "muipserver.exe"];
pub(crate) const SERVER_KEYS: [&str; 3] = ["sdkserver", "gameserver", "muipserver"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Settings {
    pub(crate) server_dir: String,
    pub(crate) client_dir: String,
    pub(crate) keep_logs: usize,
    /// 绑定的玩家 UID（GM 操作用），空表示未绑定
    pub(crate) player_uid: String,
    /// 发邮件 / 批量 GM 前自动备份存档
    pub(crate) auto_backup: bool,
    /// 备份保留份数
    pub(crate) keep_backups: usize,
    /// 关键快照（GM/邮件等操作前）保留份数，不是无限
    #[serde(default = "default_keep_pinned")]
    pub(crate) keep_pinned: usize,
    /// 关闭服务端后自动备份一次（默认开启）
    #[serde(default = "default_true")]
    pub(crate) backup_on_stop: bool,
}

fn default_true() -> bool {
    true
}

fn default_keep_pinned() -> usize {
    50
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            server_dir: String::new(),
            client_dir: String::new(),
            keep_logs: 10,
            player_uid: String::new(),
            auto_backup: true,
            keep_backups: 20,
            keep_pinned: 50,
            backup_on_stop: true,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub(crate) struct Ports {
    pub(crate) sdk: u16,
    pub(crate) game: u16,
    pub(crate) muip: u16,
    pub(crate) gm: u16,
}

impl Default for Ports {
    fn default() -> Self {
        Self {
            sdk: 21000,
            game: 23301,
            muip: 21100,
            gm: 21101,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct PortState {
    pub(crate) label: String,
    pub(crate) port: u16,
    pub(crate) listening: bool,
    pub(crate) owner: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct ExeState {
    pub(crate) name: String,
    pub(crate) present: bool,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Probe {
    pub(crate) server_dir: String,
    pub(crate) config_found: bool,
    pub(crate) data_ok: bool,
    pub(crate) client_ok: bool,
    pub(crate) token: String,
    pub(crate) db_path: String,
    pub(crate) ports: Ports,
    pub(crate) exes: Vec<ExeState>,
    pub(crate) errors: Vec<String>,
    pub(crate) warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct ProcState {
    pub(crate) name: String,
    pub(crate) running: bool,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct ServerHealth {
    pub(crate) ok: bool,
    pub(crate) online: usize,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Status {
    pub(crate) running: bool,
    pub(crate) session_dir: Option<String>,
    pub(crate) procs: Vec<ProcState>,
    pub(crate) ports: Vec<PortState>,
    pub(crate) health: Option<ServerHealth>,
}

#[derive(Default)]
pub(crate) struct Runtime {
    pub(crate) children: Vec<(String, Child)>,
    pub(crate) session_dir: Option<PathBuf>,
}

pub(crate) struct AppState {
    pub(crate) runtime: Mutex<Runtime>,
    pub(crate) settings: Mutex<Settings>,
}

/// 取设置（锁中毒也能恢复，避免一次 panic 之后所有调用都崩）
pub(crate) fn settings_of(app: &AppHandle) -> Settings {
    let st = app.state::<AppState>();
    let cloned = match st.settings.lock() {
        Ok(g) => g.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    };
    cloned
}

pub(crate) fn exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn settings_path() -> PathBuf {
    exe_dir().join("settings.json")
}

pub(crate) fn load_settings() -> Settings {
    fs::read_to_string(settings_path())
        .ok()
        .and_then(|t| serde_json::from_str::<Settings>(&t).ok())
        .unwrap_or_default()
}

pub(crate) fn persist_settings(s: &Settings) -> Result<(), String> {
    let json = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    fs::write(settings_path(), json).map_err(|e| format!("写入 settings.json 失败: {e}"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PresetItem {
    pub(crate) kind: i32,
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) qty: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct CartPreset {
    pub(crate) name: String,
    pub(crate) items: Vec<PresetItem>,
}

fn presets_path() -> PathBuf {
    exe_dir().join("presets.json")
}

pub(crate) fn load_presets() -> Vec<CartPreset> {
    fs::read_to_string(presets_path())
        .ok()
        .and_then(|t| serde_json::from_str::<Vec<CartPreset>>(&t).ok())
        .unwrap_or_default()
}

pub(crate) fn persist_presets(list: &[CartPreset]) -> Result<(), String> {
    let json = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    fs::write(presets_path(), json).map_err(|e| format!("写入 presets.json 失败: {e}"))
}

pub(crate) fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                while let Some(&n) = chars.peek() {
                    chars.next();
                    if n.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[allow(unused_unsafe)]
pub(crate) fn no_window(cmd: &mut Command) -> &mut Command {
    unsafe {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW)
    }
}

pub(crate) fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[repr(C)]
#[allow(non_snake_case)]
struct SYSTEMTIME {
    wYear: u16,
    wMonth: u16,
    wDayOfWeek: u16,
    wDay: u16,
    wHour: u16,
    wMinute: u16,
    wSecond: u16,
    wMilliseconds: u16,
}

#[link(name = "kernel32")]
extern "system" {
    fn GetLocalTime(lpSystemTime: *mut SYSTEMTIME);
}

/// 本地时间戳（YYYYMMDD-HHMMSS）
pub(crate) fn stamp_name() -> String {
    let mut st = SYSTEMTIME {
        wYear: 0,
        wMonth: 0,
        wDayOfWeek: 0,
        wDay: 0,
        wHour: 0,
        wMinute: 0,
        wSecond: 0,
        wMilliseconds: 0,
    };
    unsafe { GetLocalTime(&mut st) };
    format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}",
        st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond
    )
}
