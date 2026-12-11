// EnigmaLauncher — M1
// 通用 enigma（重返未来:1999 私服端）启动器
//
// 设计要点（性能相关，勿改坏）：
// 1. 所有 tauri command 一律 async + spawn_blocking —— 同步 command 会跑在主线程，卡死 UI。
// 2. 端口扫描只跑一次 netstat 并缓存 ~1.2s，不逐端口起进程。
// 3. 进程名查询按 PID 缓存，且只对「正在监听」的端口查。
// 4. 长耗时操作（等端口就绪）期间不持有 runtime 锁。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Mutex, OnceLock},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const SERVER_EXES: [&str; 3] = ["sdkserver.exe", "gameserver.exe", "muipserver.exe"];
const SERVER_KEYS: [&str; 3] = ["sdkserver", "gameserver", "muipserver"];

// ────────────────────────────── 数据结构 ──────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct Settings {
    server_dir: String,
    client_dir: String,
    keep_logs: usize,
    /// 绑定的玩家 UID（GM 操作用），空表示未绑定
    player_uid: String,
    /// 发邮件 / 批量 GM 前自动备份存档
    auto_backup: bool,
    /// 备份保留份数
    keep_backups: usize,
    /// 关键快照（GM/邮件等操作前）保留份数，不是无限
    #[serde(default = "default_keep_pinned")]
    keep_pinned: usize,
    /// 关闭服务端后自动备份一次（默认开启）
    #[serde(default = "default_true")]
    backup_on_stop: bool,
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
struct Ports {
    sdk: u16,
    game: u16,
    muip: u16,
    gm: u16,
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
struct PortState {
    label: String,
    port: u16,
    listening: bool,
    owner: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct ExeState {
    name: String,
    present: bool,
}

#[derive(Debug, Clone, Serialize)]
struct Probe {
    server_dir: String,
    config_found: bool,
    data_ok: bool,
    client_ok: bool,
    token: String,
    db_path: String,
    ports: Ports,
    exes: Vec<ExeState>,
    errors: Vec<String>,
    warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
struct ProcState {
    name: String,
    running: bool,
}

#[derive(Debug, Clone, Serialize)]
struct Status {
    running: bool,
    session_dir: Option<String>,
    procs: Vec<ProcState>,
    ports: Vec<PortState>,
}

#[derive(Default)]
struct Runtime {
    children: Vec<(String, Child)>,
    session_dir: Option<PathBuf>,
}

struct AppState {
    runtime: Mutex<Runtime>,
    settings: Mutex<Settings>,
}


/// 取设置（锁中毒也能恢复，避免一次 panic 之后所有调用都崩）
fn settings_of(app: &AppHandle) -> Settings {
    let st = app.state::<AppState>();
    let cloned = match st.settings.lock() {
        Ok(g) => g.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    };
    cloned
}

fn set_settings_of(app: &AppHandle, next: Settings) {
    let st = app.state::<AppState>();
    let mut guard = match st.settings.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    *guard = next;
}

// ────────────────────────────── 基础工具 ──────────────────────────────

fn exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn settings_path() -> PathBuf {
    exe_dir().join("settings.json")
}

fn load_settings() -> Settings {
    fs::read_to_string(settings_path())
        .ok()
        .and_then(|t| serde_json::from_str::<Settings>(&t).ok())
        .unwrap_or_default()
}

fn persist_settings(s: &Settings) -> Result<(), String> {
    let json = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    fs::write(settings_path(), json).map_err(|e| format!("写入 settings.json 失败: {e}"))
}

fn strip_ansi(input: &str) -> String {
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
fn no_window(cmd: &mut Command) -> &mut Command {
    unsafe {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW)
    }
}

// ────────────────────────────── 监听端口扫描（带缓存）──────────────────

type ListenMap = HashMap<u16, u32>;

static LISTEN_CACHE: OnceLock<Mutex<(Instant, ListenMap)>> = OnceLock::new();
static NAME_CACHE: OnceLock<Mutex<HashMap<u32, String>>> = OnceLock::new();

fn scan_listening() -> ListenMap {
    let mut map = ListenMap::new();
    let mut cmd = Command::new("netstat");
    cmd.args(["-ano", "-p", "tcp"]);
    let Ok(out) = no_window(&mut cmd).output() else {
        return map;
    };
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        if !line.contains("LISTENING") {
            continue;
        }
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 5 {
            continue;
        }
        let local = cols[1];
        let Some(port_str) = local.rsplit(':').next() else {
            continue;
        };
        let Ok(port) = port_str.parse::<u16>() else {
            continue;
        };
        let Ok(pid) = cols[4].parse::<u32>() else {
            continue;
        };
        map.insert(port, pid);
    }
    map
}

/// 1.2 秒内复用同一份 netstat 结果
fn listening_map() -> ListenMap {
    let cell = LISTEN_CACHE.get_or_init(|| Mutex::new((Instant::now() - Duration::from_secs(60), ListenMap::new())));
    let mut guard = cell.lock().unwrap_or_else(|e| e.into_inner());
    if guard.0.elapsed() < Duration::from_millis(1200) {
        return guard.1.clone();
    }
    let fresh = scan_listening();
    *guard = (Instant::now(), fresh.clone());
    fresh
}

fn proc_name(pid: u32) -> String {
    let cache = NAME_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(n) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&pid) {
        return n.clone();
    }
    let mut cmd = Command::new("tasklist");
    cmd.args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"]);
    let name = match no_window(&mut cmd).output() {
        Ok(out) => {
            let t = String::from_utf8_lossy(&out.stdout);
            t.split('"').nth(1).unwrap_or("?").to_string()
        }
        Err(_) => "?".to_string(),
    };
    cache.lock().unwrap_or_else(|e| e.into_inner()).insert(pid, name.clone());
    name
}

fn port_states(ports: Ports) -> Vec<PortState> {
    let map = listening_map();
    [
        ("SDK (HTTP)", ports.sdk),
        ("Game (TCP)", ports.game),
        ("MUIP (HTTP)", ports.muip),
        ("GM Bridge", ports.gm),
    ]
    .iter()
    .map(|(label, port)| match map.get(port) {
        Some(pid) => PortState {
            label: label.to_string(),
            port: *port,
            listening: true,
            owner: Some(format!("{}(PID {pid})", proc_name(*pid))),
        },
        None => PortState {
            label: label.to_string(),
            port: *port,
            listening: false,
            owner: None,
        },
    })
    .collect()
}

fn wait_port(port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        // 轮询时绕过缓存，直接看一眼
        if scan_listening().contains_key(&port) {
            return true;
        }
        thread::sleep(Duration::from_millis(400));
    }
    false
}

fn prune_logs(root: &Path, keep: usize) {
    let Ok(rd) = fs::read_dir(root) else {
        return;
    };
    let mut dirs: Vec<PathBuf> = rd
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    dirs.sort();
    let keep = keep.max(1);
    if dirs.len() > keep {
        for old in &dirs[..dirs.len() - keep] {
            let _ = fs::remove_dir_all(old);
        }
    }
}

fn pump<R: Read + Send + 'static>(reader: R, path: PathBuf) {
    thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        let mut file = fs::File::create(&path).ok();
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) => break,
                Ok(_) => {
                    let raw = String::from_utf8_lossy(&buf);
                    let line = strip_ansi(raw.trim_end_matches(['\r', '\n']));
                    if let Some(f) = file.as_mut() {
                        let _ = writeln!(f, "{line}");
                        let _ = f.flush();
                    }
                }
                Err(_) => break,
            }
        }
    });
}

// ────────────────────────────── 配置解析 ──────────────────────────────

fn config_value<'a>(root: &'a toml::Value, table: &str, key: &str) -> Option<&'a toml::Value> {
    root.get(table).and_then(|t| t.get(key))
}

fn num(v: Option<&toml::Value>) -> Option<u16> {
    v.and_then(|v| v.as_integer())
        .and_then(|i| u16::try_from(i).ok())
}

fn read_config(server_dir: &Path) -> Option<(Ports, String, String)> {
    let text = fs::read_to_string(server_dir.join("config.toml")).ok()?;
    let root: toml::Value = toml::from_str(&text).ok()?;
    let d = Ports::default();
    let ports = Ports {
        sdk: num(config_value(&root, "server", "http_port")).unwrap_or(d.sdk),
        game: num(config_value(&root, "server", "game_port")).unwrap_or(d.game),
        muip: num(config_value(&root, "muip", "port")).unwrap_or(d.muip),
        gm: num(config_value(&root, "muip_gm", "port"))
            .or_else(|| num(config_value(&root, "muip", "gm_port")))
            .unwrap_or(d.gm),
    };
    let token = config_value(&root, "muip", "token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let db = config_value(&root, "database", "path")
        .and_then(|v| v.as_str())
        .unwrap_or("./db/sonetto.db")
        .to_string();
    Some((ports, token, db))
}

fn ports_of(settings: &Settings) -> Ports {
    read_config(Path::new(&settings.server_dir))
        .map(|(p, _, _)| p)
        .unwrap_or_default()
}

fn probe_inner(settings: &Settings) -> Probe {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    let mut exes = Vec::new();
    let mut data_ok = false;
    let mut config_found = false;
    let mut token = String::new();
    let mut db_path = String::new();
    let mut ports = Ports::default();

    let server_dir = PathBuf::from(&settings.server_dir);
    if settings.server_dir.trim().is_empty() {
        errors.push("尚未选择服务端目录".into());
    } else if !server_dir.is_dir() {
        errors.push(format!("服务端目录不存在: {}", settings.server_dir));
    } else {
        for name in SERVER_EXES {
            let present = server_dir.join(name).is_file();
            if !present {
                errors.push(format!("缺少 {name}"));
            }
            exes.push(ExeState {
                name: name.to_string(),
                present,
            });
        }
        data_ok = server_dir.join("data").join("excel2json").is_dir();
        if !data_ok {
            errors.push("缺少 data/excel2json 目录（数据表）".into());
        }
        match read_config(&server_dir) {
            Some((p, t, d)) => {
                config_found = true;
                ports = p;
                token = t;
                db_path = d;
            }
            None => warnings.push("未找到/无法解析 config.toml，将使用默认端口".into()),
        }
    }

    let client_ok = !settings.client_dir.trim().is_empty()
        && PathBuf::from(&settings.client_dir)
            .join("launcher.exe")
            .is_file();
    if !settings.client_dir.trim().is_empty() && !client_ok {
        warnings.push("客户端目录里没有 launcher.exe（补丁未放置？）".into());
    }

    Probe {
        server_dir: settings.server_dir.clone(),
        config_found,
        data_ok,
        client_ok,
        token,
        db_path,
        ports,
        exes,
        errors,
        warnings,
    }
}

// ────────────────────────────── 业务（同步实现）──────────────────────

fn status_sync(app: &AppHandle) -> Status {
    let state = app.state::<AppState>();
    let settings = settings_of(app);
    let ports = ports_of(&settings);

    let mut rt = state.runtime.lock().unwrap_or_else(|e| e.into_inner());
    let mut procs = Vec::new();
    for (name, child) in rt.children.iter_mut() {
        let running = matches!(child.try_wait(), Ok(None));
        procs.push(ProcState {
            name: name.clone(),
            running,
        });
    }
    let running = procs.iter().any(|p| p.running);
    let session = rt.session_dir.as_ref().map(|p| p.display().to_string());
    drop(rt);

    Status {
        running,
        session_dir: session,
        procs,
        ports: port_states(ports),
    }
}

fn start_sync(app: &AppHandle) -> Result<String, String> {
    let state = app.state::<AppState>();
    let settings = settings_of(app);

    if settings.server_dir.trim().is_empty() {
        return Err("尚未选择服务端目录".into());
    }
    let server_dir = PathBuf::from(&settings.server_dir);
    let probe = probe_inner(&settings);
    if !probe.errors.is_empty() {
        return Err(probe.errors.join("；"));
    }

    // 端口预检：只说端口与占用进程，不猜业务
    let occupied: Vec<String> = port_states(probe.ports)
        .into_iter()
        .filter(|p| p.listening)
        .map(|p| match p.owner {
            Some(o) => format!("端口 {} 已被占用（{}）", p.port, o),
            None => format!("端口 {} 已被占用", p.port),
        })
        .collect();
    if !occupied.is_empty() {
        return Err(occupied.join("\n"));
    }

    let log_root = exe_dir().join("logs");
    let session = log_root.join(chrono_like_now());
    fs::create_dir_all(&session).map_err(|e| format!("创建日志目录失败: {e}"))?;
    prune_logs(&log_root, settings.keep_logs);

    {
        let mut rt = state.runtime.lock().unwrap_or_else(|e| e.into_inner());
        rt.children.clear();
        rt.session_dir = Some(session.clone());
    }

    for (idx, exe) in SERVER_EXES.iter().enumerate() {
        let key = SERVER_KEYS[idx];
        let mut cmd = Command::new(server_dir.join(exe));
        cmd.current_dir(&server_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = no_window(&mut cmd)
            .spawn()
            .map_err(|e| format!("启动 {exe} 失败: {e}"))?;

        if let Some(out) = child.stdout.take() {
            pump(out, session.join(format!("{key}.log")));
        }
        if let Some(err) = child.stderr.take() {
            pump(err, session.join(format!("{key}.err.log")));
        }
        // 只在写入时短暂持锁
        state
            .runtime
            .lock()
            .unwrap()
            .children
            .push((key.to_string(), child));

        let ready_port = match idx {
            0 => probe.ports.sdk,
            1 => probe.ports.game,
            _ => probe.ports.muip,
        };
        let timeout = if idx == 1 { 40 } else { 20 };
        if !wait_port(ready_port, Duration::from_secs(timeout)) {
            return Err(format!(
                "{key} 启动后端口 {ready_port} 在 {timeout} 秒内未监听，请查看日志：{}",
                session.display()
            ));
        }
    }
    Ok(session.display().to_string())
}

fn stop_sync(app: &AppHandle) -> Result<Option<String>, String> {
    let state = app.state::<AppState>();
    let settings = settings_of(app);
    let ports = ports_of(&settings);

    // 先摘下 children，避免在锁内做耗时的 kill/wait
    let children: Vec<(String, Child)> = {
        let mut rt = state.runtime.lock().unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut rt.children)
    };
    for (_, mut child) in children {
        let _ = child.kill();
        let _ = child.wait();
    }

    // 兜底：仍占用端口的残留进程（按端口找，不按进程名猜）
    let map = scan_listening();
    for port in [ports.sdk, ports.game, ports.muip, ports.gm] {
        if let Some(pid) = map.get(&port) {
            let mut cmd = Command::new("taskkill");
            cmd.args(["/F", "/PID", &pid.to_string()]);
            let _ = no_window(&mut cmd).output();
        }
    }

    // 关闭后自动备份一次存档（默认开启）
    if settings.backup_on_stop {
        // 给文件句柄一点释放时间，避免读到 -wal 未落盘的中间状态
        std::thread::sleep(Duration::from_millis(600));
        match backup_create(app, "关闭服务端后") {
            Ok(meta) => Ok(Some(meta.file)),
            Err(e) => {
                eprintln!("关闭后自动备份失败: {e}");
                Ok(None)
            }
        }
    } else {
        Ok(None)
    }
}

fn tail_sync(app: &AppHandle, which: &str, lines: usize) -> String {
    let session = {
        let state = app.state::<AppState>();
        let rt = state.runtime.lock().unwrap_or_else(|e| e.into_inner());
        rt.session_dir.clone()
    };
    let Some(dir) = session else {
        return String::new();
    };
    let path = dir.join(format!("{which}.log"));
    let Ok(mut f) = fs::File::open(&path) else {
        return String::new();
    };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    // 只读尾部 256KB，避免日志变大后每次轮询都读全量
    let start = len.saturating_sub(256 * 1024);
    if start > 0 {
        let _ = f.seek(SeekFrom::Start(start));
    }
    let mut buf = String::new();
    let _ = f.read_to_string(&mut buf);
    let mut all: Vec<&str> = buf.lines().collect();
    if start > 0 && !all.is_empty() {
        all.remove(0); // 丢掉被截断的半行
    }
    let n = lines.max(1);
    let begin = all.len().saturating_sub(n);
    all[begin..].join("\n")
}

fn launch_game_sync(app: &AppHandle) -> Result<String, String> {
    let settings = settings_of(app);
    if settings.client_dir.trim().is_empty() {
        return Err("尚未选择客户端目录".into());
    }
    let dir = PathBuf::from(&settings.client_dir);
    let launcher = dir.join("launcher.exe");
    if !launcher.is_file() {
        return Err(format!("客户端目录里没有 launcher.exe：{}", dir.display()));
    }
    let script = format!(
        "Start-Process -FilePath '{}' -WorkingDirectory '{}' -Verb RunAs",
        launcher.display().to_string().replace('\'', "''"),
        dir.display().to_string().replace('\'', "''")
    );
    let mut cmd = Command::new("powershell");
    cmd.args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script]);
    no_window(&mut cmd)
        .spawn()
        .map_err(|e| format!("提权启动失败: {e}"))?;
    Ok("已请求以管理员身份启动游戏".into())
}

fn chrono_like_now() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let (y, mo, d) = civil_from_days(days as i64);
    format!("{y:04}{mo:02}{d:02}-{h:02}{m:02}{s:02}")
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

// ────────────────────────────── MUIP 调用（M2a）─────────────────────

fn http_client() -> Result<reqwest::blocking::Client, String> {
    // 必须 no_proxy：本机可能开着系统代理，localhost 不应走代理
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(10))
        .no_proxy()
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {e}"))
}

fn muip_base_and_token(app: &AppHandle) -> Result<(String, String), String> {
    let settings = settings_of(app);
    let (ports, token, _db) = read_config(Path::new(&settings.server_dir))
        .ok_or_else(|| "读不到 config.toml，请先选择服务端目录".to_string())?;
    Ok((format!("http://127.0.0.1:{}", ports.muip), token))
}

fn http_get_json(app: &AppHandle, path: &str) -> Result<serde_json::Value, String> {
    let (base, _) = muip_base_and_token(app)?;
    http_client()?
        .get(format!("{base}{path}"))
        .send()
        .map_err(|e| format!("请求 MUIP 失败（服务端是否已启动？）: {e}"))?
        .json::<serde_json::Value>()
        .map_err(|e| format!("解析 MUIP 响应失败: {e}"))
}

fn gm_exec_sync(
    app: &AppHandle,
    player_uid: &str,
    command: &str,
) -> Result<serde_json::Value, String> {
    let (base, token) = muip_base_and_token(app)?;
    let body = serde_json::json!({
        "token": token,
        "player_uid": player_uid,
        "command": command,
    });
    let resp = http_client()?
        .post(format!("{base}/api/run_gm_cmd"))
        .json(&body)
        .send()
        .map_err(|e| format!("请求 MUIP 失败（服务端是否已启动？）: {e}"))?;
    let status = resp.status();
    resp.json::<serde_json::Value>()
        .map_err(|e| format!("解析 GM 响应失败 (HTTP {status}): {e}"))
}

// ────────────────────────────── 数据库：库存读取 / 邮件发放 ────────────

fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 定位 sonetto.db：优先 config.toml 的 database.path，其次 <server>/db/sonetto.db
fn db_file(app: &AppHandle) -> Result<PathBuf, String> {
    let settings = settings_of(app);
    if settings.server_dir.trim().is_empty() {
        return Err("尚未选择服务端目录".into());
    }
    let server_dir = PathBuf::from(&settings.server_dir);
    if let Some((_, _, db)) = read_config(&server_dir) {
        let p = PathBuf::from(&db);
        let abs = if p.is_absolute() {
            p
        } else {
            server_dir.join(p.to_string_lossy().trim_start_matches("./"))
        };
        if abs.is_file() {
            return Ok(abs);
        }
    }
    let fallback = server_dir.join("db").join("sonetto.db");
    if fallback.is_file() {
        return Ok(fallback);
    }
    Err(format!("找不到数据库文件：{}", fallback.display()))
}

#[derive(Serialize)]
struct InvRow {
    kind: String,
    id: String,
    quantity: i64,
}

#[derive(Serialize, Default)]
struct Inventory {
    items: Vec<InvRow>,
    currencies: Vec<InvRow>,
    equips: Vec<InvRow>,
    power: Vec<InvRow>,
    insight: Vec<InvRow>,
    /// 已拥有皮肤 id 列表（读 hero_all_skins，这是权威来源）
    skins: Vec<String>,
    /// 已拥有心相实例（uid 用于 `psychube max <uid>`）
    psy_owned: Vec<EquipInstance>,
}

#[derive(Serialize)]
struct EquipInstance {
    uid: i64,
    equip_id: i32,
    level: i32,
    break_lv: i32,
    refine_lv: i32,
}

fn inv_sync(app: &AppHandle, uid: i64) -> Result<Inventory, String> {
    let path = db_file(app)?;
    // 优先只读打开；若数据库处于 WAL 模式导致只读失败，退回普通打开 + query_only
    let conn = match rusqlite::Connection::open_with_flags(
        &path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    ) {
        Ok(c) => c,
        Err(_) => {
            let c = rusqlite::Connection::open(&path)
                .map_err(|e| format!("打开数据库失败: {e}"))?;
            let _ = c.pragma_update(None, "query_only", true);
            c
        }
    };

    let mut inv = Inventory::default();

    let mut st = conn
        .prepare("SELECT item_id, quantity FROM items WHERE user_id=?1 AND quantity>0")
        .map_err(|e| format!("查询 items 失败: {e}"))?;
    let rows = st
        .query_map([uid], |r| {
            Ok(InvRow {
                kind: "item".into(),
                id: r.get::<_, i64>(0)?.to_string(),
                quantity: r.get(1)?,
            })
        })
        .map_err(|e| format!("读取 items 失败: {e}"))?;
    inv.items = rows.filter_map(Result::ok).collect();

    let mut st = conn
        .prepare("SELECT currency_id, quantity FROM currencies WHERE user_id=?1 AND quantity>0")
        .map_err(|e| format!("查询 currencies 失败: {e}"))?;
    let rows = st
        .query_map([uid], |r| {
            Ok(InvRow {
                kind: "currency".into(),
                id: r.get::<_, i64>(0)?.to_string(),
                quantity: r.get(1)?,
            })
        })
        .map_err(|e| format!("读取 currencies 失败: {e}"))?;
    inv.currencies = rows.filter_map(Result::ok).collect();

    // 心相：每条记录一个 uid，按 equip_id 聚合成件数
    let mut st = conn
        .prepare("SELECT equip_id, COUNT(*) FROM equipment WHERE user_id=?1 GROUP BY equip_id")
        .map_err(|e| format!("查询 equipment 失败: {e}"))?;
    let rows = st
        .query_map([uid], |r| {
            Ok(InvRow {
                kind: "equipment".into(),
                id: r.get::<_, i64>(0)?.to_string(),
                quantity: r.get(1)?,
            })
        })
        .map_err(|e| format!("读取 equipment 失败: {e}"))?;
    inv.equips = rows.filter_map(Result::ok).collect();

    let mut st = conn
        .prepare("SELECT item_id, SUM(quantity) FROM power_items WHERE user_id=?1 GROUP BY item_id")
        .map_err(|e| format!("查询 power_items 失败: {e}"))?;
    let rows = st
        .query_map([uid], |r| {
            Ok(InvRow {
                kind: "powerItem".into(),
                id: r.get::<_, i64>(0)?.to_string(),
                quantity: r.get(1)?,
            })
        })
        .map_err(|e| format!("读取 power_items 失败: {e}"))?;
    inv.power = rows.filter_map(Result::ok).collect();

    let mut st = conn
        .prepare("SELECT item_id, SUM(quantity) FROM insight_items WHERE user_id=?1 GROUP BY item_id")
        .map_err(|e| format!("查询 insight_items 失败: {e}"))?;
    let rows = st
        .query_map([uid], |r| {
            Ok(InvRow {
                kind: "insightItem".into(),
                id: r.get::<_, i64>(0)?.to_string(),
                quantity: r.get(1)?,
            })
        })
        .map_err(|e| format!("读取 insight_items 失败: {e}"))?;
    inv.insight = rows.filter_map(Result::ok).collect();

    let mut st = conn
        .prepare(
            "SELECT uid, equip_id, COALESCE(level,0), COALESCE(break_lv,0), COALESCE(refine_lv,0) \
             FROM equipment WHERE user_id=?1 ORDER BY equip_id, uid",
        )
        .map_err(|e| format!("查询 equipment 失败: {e}"))?;
    let rows = st
        .query_map([uid], |r| {
            Ok(EquipInstance {
                uid: r.get(0)?,
                equip_id: r.get(1)?,
                level: r.get(2)?,
                break_lv: r.get(3)?,
                refine_lv: r.get(4)?,
            })
        })
        .map_err(|e| format!("读取 equipment 失败: {e}"))?;
    inv.psy_owned = rows.filter_map(Result::ok).collect();

    // 皮肤：hero_all_skins 是权威表（/api/materials 只覆盖付费皮肤，不能用来反推）
    if let Ok(mut st) = conn.prepare("SELECT skin_id FROM hero_all_skins WHERE user_id=?1") {
        if let Ok(rows) = st.query_map([uid], |r| r.get::<_, i64>(0)) {
            inv.skins = rows
                .filter_map(Result::ok)
                .map(|v| v.to_string())
                .collect();
        }
    }

    Ok(inv)
}

#[derive(Deserialize)]
struct MailLine {
    kind: i32,
    id: i32,
    count: i32,
}

/// 往 user_mails 插一封带附件的邮件（玩家进邮箱一次领取全部）
fn send_mail_sync(
    app: &AppHandle,
    uid: i64,
    title: &str,
    content: &str,
    lines: &[MailLine],
) -> Result<i64, String> {
    if lines.is_empty() {
        return Err("附件为空".into());
    }
    let attachment = lines
        .iter()
        .map(|l| format!("{}#{}#{}", l.kind, l.id, l.count))
        .collect::<Vec<_>>()
        .join("|");

    auto_backup(app, "发邮件前")?;
    let path = db_file(app)?;
    let conn = rusqlite::Connection::open(&path).map_err(|e| format!("打开数据库失败: {e}"))?;
    let _ = conn.busy_timeout(Duration::from_secs(5));

    conn.execute(
        "INSERT INTO user_mails \
         (user_id, mail_id, params, attachment, state, create_time, sender, title, content, \
          copy, expire_time, sender_type, jump_title, jump, is_lock) \
         VALUES (?1, ?2, '', ?3, 0, ?4, ?5, ?6, ?7, '', 0, 1, '', '', 0)",
        rusqlite::params![uid, 1i64, attachment, now_ms(), "GM", title, content],
    )
    .map_err(|e| format!("写入邮件失败（服务端是否占用数据库？）: {e}"))?;

    Ok(conn.last_insert_rowid())
}

// ────────────────────────────── 卡池配置（config.toml）──────────────

fn excel_dir(app: &AppHandle) -> PathBuf {
    let settings = settings_of(app);
    let server = PathBuf::from(&settings.server_dir);
    // 优先用 config.toml 里的 [paths] excel_data
    if let Ok(text) = fs::read_to_string(server.join("config.toml")) {
        if let Ok(v) = toml::from_str::<toml::Value>(&text) {
            if let Some(dir) = v
                .get("paths")
                .and_then(|p| p.get("excel_data"))
                .and_then(|d| d.as_str())
            {
                let p = PathBuf::from(dir);
                let abs = if p.is_absolute() {
                    p
                } else {
                    server.join(dir.trim_start_matches("./"))
                };
                if abs.is_dir() {
                    return abs;
                }
            }
        }
    }
    server.join("data").join("excel2json")
}

fn config_file(app: &AppHandle) -> Result<PathBuf, String> {
    let settings = settings_of(app);
    if settings.server_dir.trim().is_empty() {
        return Err("尚未选择服务端目录".into());
    }
    let p = PathBuf::from(&settings.server_dir).join("config.toml");
    if !p.is_file() {
        return Err(format!("找不到 config.toml：{}", p.display()));
    }
    Ok(p)
}

#[derive(Serialize)]
struct PoolEntry {
    id: String,
    /// 同名多池时的候选 id
    cand: Vec<i32>,
    /// 自动消歧后选定的 pool id（空 = 服务端无此池）
    pick: String,
    /// 消歧说明：复刻·原池 / 同期同名 N 个 / 服务端无此池
    pnote: String,
    major: String,
    version: String,
    ptype: String,
    name_cn: String,
    name_en: String,
    start: String,
    end: String,
    up: String,
    cover_path: String,
}

/// 从本地 data/pools.csv 读卡池目录（含版本、封面、候选 id）
fn pools_catalog_sync() -> Result<Vec<PoolEntry>, String> {
    let (idx, rows) = read_table("pools.csv")?;
    let dir = data_dir().join("pool_covers");
    Ok(rows
        .into_iter()
        .map(|r| {
            let cover = cell(&r, &idx, "cover");
            let mut cover_path = String::new();
            if !cover.is_empty() {
                let p = dir.join(&cover);
                if p.is_file() {
                    cover_path = p.display().to_string();
                }
            }
            let cand = cell(&r, &idx, "cand")
                .split(',')
                .filter_map(|x| x.trim().parse::<i32>().ok())
                .collect();
            PoolEntry {
                id: cell(&r, &idx, "id"),
                pick: cell(&r, &idx, "pick"),
                pnote: cell(&r, &idx, "pnote"),
                cand,
                major: cell(&r, &idx, "major"),
                version: cell(&r, &idx, "version"),
                ptype: cell(&r, &idx, "ptype"),
                name_cn: cell(&r, &idx, "name_cn"),
                name_en: cell(&r, &idx, "name_en"),
                start: cell(&r, &idx, "start"),
                end: cell(&r, &idx, "end"),
                up: cell(&r, &idx, "up"),
                cover_path,
            }
        })
        .collect())
}

#[derive(Serialize)]
struct PoolsConfig {
    ids: Vec<i32>,
    toml_path: String,
    /// 是否找到 permanent_pool_ids 这一行
    found: bool,
}

fn pools_get_sync(app: &AppHandle) -> Result<PoolsConfig, String> {
    let path = config_file(app)?;
    let text = fs::read_to_string(&path).map_err(|e| format!("读取 config.toml 失败: {e}"))?;
    let v: toml::Value = toml::from_str(&text).map_err(|e| format!("解析 config.toml 失败: {e}"))?;
    let arr = v
        .get("summon")
        .and_then(|s| s.get("permanent_pool_ids"))
        .and_then(|a| a.as_array());
    let (ids, found) = match arr {
        Some(a) => (
            a.iter()
                .filter_map(|x| x.as_integer().map(|i| i as i32))
                .collect::<Vec<_>>(),
            true,
        ),
        None => (Vec::new(), false),
    };
    Ok(PoolsConfig {
        ids,
        toml_path: path.display().to_string(),
        found,
    })
}

fn pools_save_sync(app: &AppHandle, ids: Vec<i32>) -> Result<String, String> {
    let path = config_file(app)?;
    let text = fs::read_to_string(&path).map_err(|e| format!("读取 config.toml 失败: {e}"))?;

    // 只替换 permanent_pool_ids 这一行，保留其它所有内容与注释
    // 注意：必须用 split_inclusive 保留原行尾（该文件是 CRLF，用 lines()+\n 会把全文改成 LF）
    let mut out = String::with_capacity(text.len() + 64);
    let mut replaced = false;
    for line in text.split_inclusive('\n') {
        let body = line.trim_end_matches(['\r', '\n']);
        let ending = &line[body.len()..];
        if !replaced && body.trim_start().starts_with("permanent_pool_ids") {
            let indent = &body[..body.len() - body.trim_start().len()];
            let list = ids
                .iter()
                .map(|i| i.to_string())
                .collect::<Vec<_>>()
                .join(", ");
            out.push_str(&format!("{indent}permanent_pool_ids = [{list}]"));
            out.push_str(ending);
            replaced = true;
        } else {
            out.push_str(line);
        }
    }
    if !replaced {
        return Err("config.toml 里没有找到 permanent_pool_ids 这一行".into());
    }

    // 写前备份
    let stamp = chrono_like_now();
    let bak = path.with_file_name(format!("config.toml.bak-{stamp}"));
    fs::copy(&path, &bak).map_err(|e| format!("备份 config.toml 失败: {e}"))?;

    fs::write(&path, &out).map_err(|e| format!("写入 config.toml 失败: {e}"))?;

    // 写后校验：解析失败自动还原
    match toml::from_str::<toml::Value>(&out) {
        Ok(_) => Ok(bak
            .file_name()
            .map(|f| f.to_string_lossy().to_string())
            .unwrap_or_default()),
        Err(e) => {
            let _ = fs::copy(&bak, &path);
            Err(format!("保存后 TOML 解析失败，已自动还原：{e}"))
        }
    }
}

/// 删除一个心相实例（被角色装备中的不允许删）
fn equip_delete_sync(app: &AppHandle, uid: i64, player_id: i64) -> Result<(), String> {
    let path = db_file(app)?;
    let conn = rusqlite::Connection::open(&path).map_err(|e| format!("打开数据库失败: {e}"))?;
    let _ = conn.busy_timeout(Duration::from_secs(5));

    // 被任何角色装备中 → 拒绝
    let equipped: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM heroes WHERE user_id=?1 AND default_equip_uid=?2",
            rusqlite::params![player_id, uid],
            |r| r.get(0),
        )
        .unwrap_or(0);
    if equipped > 0 {
        return Err("这个心相正被角色装备中，请先在游戏里卸下".into());
    }
    // 清理队伍编成里的引用（若表结构不同则忽略）
    let _ = conn.execute(
        "DELETE FROM hero_group_equips WHERE equip_uid=?1",
        rusqlite::params![uid],
    );

    let n = conn
        .execute(
            "DELETE FROM equipment WHERE uid=?1 AND user_id=?2",
            rusqlite::params![uid, player_id],
        )
        .map_err(|e| format!("删除失败: {e}"))?;
    if n == 0 {
        return Err(format!("找不到该心相实例（uid {uid}）"));
    }
    Ok(())
}

/// 修改心相实例的等级 / 突破 / 精炼（enigma 只有 `psychube max`，没有单项命令，故走 DB）
/// 改完需要重新登录（或重进心相界面）客户端才会刷新
#[allow(clippy::too_many_arguments)]
fn equip_set_sync(
    app: &AppHandle,
    uid: i64,
    player_id: i64,
    level: i32,
    break_lv: i32,
    refine_lv: i32,
) -> Result<(), String> {
    if !(1..=60).contains(&level) {
        return Err("等级需在 1~60 之间".into());
    }
    if !(0..=5).contains(&break_lv) {
        return Err("突破需在 0~5 之间".into());
    }
    if !(1..=5).contains(&refine_lv) {
        return Err("精炼需在 1~5 之间".into());
    }
    let path = db_file(app)?;
    let conn = rusqlite::Connection::open(&path).map_err(|e| format!("打开数据库失败: {e}"))?;
    let _ = conn.busy_timeout(Duration::from_secs(5));
    let n = conn
        .execute(
            "UPDATE equipment SET level=?1, break_lv=?2, refine_lv=?3, updated_at=?4 \
             WHERE uid=?5 AND user_id=?6",
            rusqlite::params![level, break_lv, refine_lv, now_ms(), uid, player_id],
        )
        .map_err(|e| format!("写入 equipment 失败: {e}"))?;
    if n == 0 {
        return Err(format!("找不到该心相实例（uid {uid}）"));
    }
    Ok(())
}

// ────────────────────────────── 存档备份 / 恢复 ──────────────────────

#[derive(Serialize, Deserialize, Clone)]
struct BackupMeta {
    file: String,
    created_at: i64,
    note: String,
    size: u64,
    heroes: i64,
    items: i64,
    equips: i64,
    users: i64,
    /// 各章已通关关数，如 "101:16,102:15,105:21"
    #[serde(default)]
    chapters: String,
}

fn backup_dir() -> PathBuf {
    let dir = exe_dir().join("backups");
    let _ = fs::create_dir_all(&dir);
    dir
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

/// 备份文件名用 **本地时间**（旧实现用 UTC，比本地少 8 小时）
fn stamp_name() -> String {
    let mut st = SYSTEMTIME {
        wYear: 0, wMonth: 0, wDayOfWeek: 0, wDay: 0,
        wHour: 0, wMinute: 0, wSecond: 0, wMilliseconds: 0,
    };
    unsafe { GetLocalTime(&mut st) };
    format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}",
        st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond
    )
}

/// 读取一个 db 的统计（只读）
fn db_stats(path: &Path) -> (i64, i64, i64, i64) {
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    ) else {
        return (0, 0, 0, 0);
    };
    let q = |sql: &str| -> i64 {
        conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap_or(0)
    };
    (
        q("SELECT COUNT(*) FROM heroes"),
        q("SELECT COUNT(*) FROM items"),
        q("SELECT COUNT(*) FROM equipment"),
        q("SELECT COUNT(*) FROM users"),
    )
}

fn backup_create(app: &AppHandle, note: &str) -> Result<BackupMeta, String> {
    let src = db_file(app)?;
    let dir = backup_dir();
    let base = format!("sonetto-{}.db", stamp_name());
    let mut dst = dir.join(&base);
    let mut n = 1;
    while dst.exists() {
        dst = dir.join(format!("sonetto-{}-{}.db", stamp_name(), n));
        n += 1;
    }
    // 一致性快照：优先 VACUUM INTO（不会拷到写了一半的页），失败再退回文件复制
    let vacuum_ok = (|| -> bool {
        let Ok(conn) = rusqlite::Connection::open_with_flags(
            &src,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        ) else {
            return false;
        };
        let target = dst.display().to_string();
        if target.contains('\'') {
            return false;
        }
        conn.execute("VACUUM INTO ?1", rusqlite::params![target]).is_ok()
    })();
    if !vacuum_ok {
        fs::copy(&src, &dst).map_err(|e| format!("复制存档失败: {e}"))?;
    }
    // 校验：坏备份直接报错，而不是静默存一份废档
    if !db_integrity_ok(&dst) {
        let _ = fs::remove_file(&dst);
        return Err("备份校验失败（integrity_check 未通过），已删除该备份".into());
    }
    let (h, i, e, u) = db_stats(&dst);
    let meta = BackupMeta {
        file: dst.file_name().unwrap_or_default().to_string_lossy().to_string(),
        created_at: now_ms(),
        note: note.to_string(),
        size: dst.metadata().map(|m| m.len()).unwrap_or(0),
        heroes: h,
        items: i,
        equips: e,
        users: u,
        chapters: db_chapter_progress(&dst),
    };
    let _ = fs::write(
        dir.join(format!("{}.json", meta.file)),
        serde_json::to_string_pretty(&meta).unwrap_or_default(),
    );
    prune_backups(app);
    Ok(meta)
}

/// 备份完整性校验
fn db_integrity_ok(path: &Path) -> bool {
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    ) else {
        return false;
    };
    conn.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
        .map(|v| v.eq_ignore_ascii_case("ok"))
        .unwrap_or(false)
}

/// 各章已通关关数摘要，如 "101:16,102:15,105:21"
fn db_chapter_progress(path: &Path) -> String {
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    ) else {
        return String::new();
    };
    let Ok(mut st) = conn.prepare(
        "SELECT chapter_id, COUNT(*) FROM user_dungeons WHERE star > 0 GROUP BY chapter_id ORDER BY chapter_id",
    ) else {
        return String::new();
    };
    let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)));
    let Ok(rows) = rows else { return String::new() };
    rows.filter_map(Result::ok)
        .map(|(c, n)| format!("{c}:{n}"))
        .collect::<Vec<_>>()
        .join(",")
}

fn backup_meta_json(p: &Path) -> serde_json::Value {
    fs::read_to_string(p.with_extension("db.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .unwrap_or(serde_json::Value::Null)
}

/// 清理旧备份：
/// - **关键操作前的快照永久保留**（备注含 GM / 邮件 / 心相 / 洞悉）
/// - 其余按 **meta.created_at**（真实创建时间）从旧到新清理，保留最近 keep 份
fn prune_backups(app: &AppHandle) {
    let settings = settings_of(app);
    let keep = settings.keep_backups.max(1);
    let keep_pinned = settings.keep_pinned.max(5);
    let dir = backup_dir();
    let Ok(rd) = fs::read_dir(&dir) else { return };

    let mut normal: Vec<(i64, PathBuf)> = Vec::new();
    let mut pinned: Vec<(i64, PathBuf)> = Vec::new();

    for p in rd.filter_map(Result::ok).map(|e| e.path()) {
        let is_db = p
            .extension()
            .map(|x| x.eq_ignore_ascii_case("db"))
            .unwrap_or(false);
        if !is_db {
            continue;
        }
        let meta = backup_meta_json(&p);
        let note = meta.get("note").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let ts = meta.get("created_at").and_then(|x| x.as_i64()).unwrap_or_else(|| {
            p.metadata()
                .ok()
                .and_then(|md| md.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0)
        });
        let is_key = note.contains("GM")
            || note.contains("邮件")
            || note.contains("心相")
            || note.contains("洞悉");
        if is_key {
            pinned.push((ts, p));
        } else {
            normal.push((ts, p));
        }
    }

    // 普通备份：保留最近 keep 份
    normal.sort_by_key(|(ts, _)| *ts);
    let over = normal.len().saturating_sub(keep);
    for (_, old) in normal.into_iter().take(over) {
        remove_backup_file(&old);
    }

    // 关键快照：保留最近 keep_pinned 份（可配置，不是无限）
    pinned.sort_by_key(|(ts, _)| *ts);
    let over = pinned.len().saturating_sub(keep_pinned);
    for (_, old) in pinned.into_iter().take(over) {
        remove_backup_file(&old);
    }
}

fn remove_backup_file(old: &Path) {
    let sidecar = PathBuf::from(format!("{}.json", old.display()));
    let _ = fs::remove_file(old);
    let _ = fs::remove_file(sidecar);
}

fn backup_list_sync(app: &AppHandle) -> Result<Vec<BackupMeta>, String> {
    let _ = app;
    let dir = backup_dir();
    let Ok(rd) = fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for p in rd.filter_map(Result::ok).map(|e| e.path()) {
        if !p
            .extension()
            .map(|x| x.eq_ignore_ascii_case("db"))
            .unwrap_or(false)
        {
            continue;
        }
        let file = p.file_name().unwrap_or_default().to_string_lossy().to_string();
        let sidecar = PathBuf::from(format!("{}.json", p.display()));
        let mut meta = fs::read_to_string(&sidecar)
            .ok()
            .and_then(|t| serde_json::from_str::<BackupMeta>(&t).ok())
            .unwrap_or_else(|| {
                let (h, i, e, u) = db_stats(&p);
                BackupMeta {
                    file: file.clone(),
                    created_at: p
                        .metadata()
                        .ok()
                        .and_then(|m| m.modified().ok())
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_millis() as i64)
                        .unwrap_or(0),
                    note: String::new(),
                    size: p.metadata().map(|m| m.len()).unwrap_or(0),
                    heroes: h,
                    items: i,
                    equips: e,
                    users: u,
                    chapters: db_chapter_progress(&p),
                }
            });
        meta.file = file;
        out.push(meta);
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(out)
}

fn backup_preview_sync(app: &AppHandle, file: &str) -> Result<BackupMeta, String> {
    let _ = app;
    let p = backup_dir().join(file);
    if !p.is_file() {
        return Err("备份文件不存在".into());
    }
    let (h, i, e, u) = db_stats(&p);
    Ok(BackupMeta {
        file: file.to_string(),
        created_at: p
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0),
        note: String::new(),
        size: p.metadata().map(|m| m.len()).unwrap_or(0),
        heroes: h,
        items: i,
        equips: e,
        users: u,
        chapters: db_chapter_progress(&p),
    })
}

fn backup_delete_sync(app: &AppHandle, file: &str) -> Result<(), String> {
    let _ = app;
    let p = backup_dir().join(file);
    if !p.is_file() {
        return Err("备份文件不存在".into());
    }
    fs::remove_file(&p).map_err(|e| format!("删除失败: {e}"))?;
    let _ = fs::remove_file(PathBuf::from(format!("{}.json", p.display())));
    Ok(())
}

fn gameserver_port(app: &AppHandle) -> u16 {
    let settings = settings_of(app);
    read_config(Path::new(&settings.server_dir))
        .map(|(p, _, _)| p.game)
        .unwrap_or(23301)
}

fn backup_restore_sync(app: &AppHandle, file: &str) -> Result<String, String> {
    let p = backup_dir().join(file);
    if !p.is_file() {
        return Err("备份文件不存在".into());
    }
    // 服务端在跑时禁止恢复：SQLite 被占用且内存状态会不一致
    if scan_listening().contains_key(&gameserver_port(app)) {
        return Err("服务端正在运行，请先停止服务端再恢复存档".into());
    }
    let dst = db_file(app)?;
    // 恢复前先自动留一份当前存档
    let safety = backup_create(app, "恢复前自动备份")?;
    fs::copy(&p, &dst).map_err(|e| format!("写入存档失败: {e}"))?;
    // 清掉可能残留的 WAL/SHM，避免与新主库不一致
    let _ = fs::remove_file(format!("{}-wal", dst.display()));
    let _ = fs::remove_file(format!("{}-shm", dst.display()));
    Ok(safety.file)
}

/// 发邮件 / 批量 GM 前的自动备份（失败不阻塞主流程）
/// 自动备份：**不再吞掉错误**。失败会重试 3 次，仍失败则写 backups/backup-error.log，
/// 并把错误返回给调用方（GM 命令会把它显示在界面上）。
fn auto_backup(app: &AppHandle, note: &str) -> Result<(), String> {
    if !settings_of(app).auto_backup {
        return Ok(());
    }
    let mut last = String::new();
    for attempt in 1..=3 {
        match backup_create(app, note) {
            Ok(_) => return Ok(()),
            Err(e) => {
                last = e;
                std::thread::sleep(Duration::from_millis(250 * attempt as u64));
            }
        }
    }
    let dir = backup_dir();
    let _ = fs::create_dir_all(&dir);
    let line = format!(
        "{}  备份失败(重试3次)  备注={}  错误={}\n",
        stamp_name(),
        note,
        last
    );
    let _ = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("backup-error.log"))
        .and_then(|mut f| {
            use std::io::Write as _;
            f.write_all(line.as_bytes())
        });
    eprintln!("自动备份失败: {last}");
    Err(last)
}

// ────────────────────────────── 图鉴数据（本地 CSV）─────────────────

/// 数据目录：优先 exe 同级 data，其次上一级 data（开发态）
fn data_dir() -> PathBuf {
    let base = exe_dir();
    let a = base.join("data");
    if a.is_dir() {
        return a;
    }
    let b = base
        .parent()
        .map(|p| p.join("data"))
        .unwrap_or_else(|| a.clone());
    if b.is_dir() {
        return b;
    }
    let _ = fs::create_dir_all(&a);
    a
}

/// 极简 CSV 解析（支持双引号包裹与 "" 转义，够用）
fn parse_csv(text: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut field = String::new();
    let mut row: Vec<String> = Vec::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                if in_quotes {
                    if chars.peek() == Some(&'"') {
                        chars.next();
                        field.push('"');
                    } else {
                        in_quotes = false;
                    }
                } else {
                    in_quotes = true;
                }
            }
            ',' if !in_quotes => {
                row.push(std::mem::take(&mut field));
            }
            '\r' => {}
            '\n' if !in_quotes => {
                row.push(std::mem::take(&mut field));
                if row.iter().any(|v| !v.is_empty()) {
                    rows.push(std::mem::take(&mut row));
                } else {
                    row.clear();
                }
            }
            _ => field.push(c),
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        if row.iter().any(|v| !v.is_empty()) {
            rows.push(row);
        }
    }
    rows
}

/// 读 CSV → (表头索引, 数据行)
fn read_table(name: &str) -> Result<(HashMap<String, usize>, Vec<Vec<String>>), String> {
    let path = data_dir().join(name);
    let text = fs::read_to_string(&path)
        .map_err(|e| format!("读取 {} 失败（data 目录缺失？）: {e}", path.display()))?;
    // PowerShell 导出的 CSV 带 UTF-8 BOM，会污染第一列表头 → 必须先剥掉
    let text = text.trim_start_matches('\u{feff}');
    let mut rows = parse_csv(text);
    if rows.is_empty() {
        return Ok((HashMap::new(), Vec::new()));
    }
    let header = rows.remove(0);
    let idx: HashMap<String, usize> = header
        .iter()
        .enumerate()
        .map(|(i, h)| (i, h.trim().trim_start_matches('\u{feff}').to_string()))
        .map(|(i, h)| (h, i))
        .collect();
    Ok((idx, rows))
}

fn cell(row: &[String], idx: &HashMap<String, usize>, key: &str) -> String {
    idx.get(key)
        .and_then(|i| row.get(*i))
        .cloned()
        .unwrap_or_default()
        .trim()
        .to_string()
}

#[derive(Serialize)]
struct DexItem {
    id: String,
    ty: String,
    name_cn: String,
    name_en: String,
    rare: String,
    category: String,
    group: String,
    icon: String,
    icon_path: String,
    note: String,
}

#[derive(Serialize)]
struct DexChar {
    id: String,
    name_cn: String,
    name_en: String,
    rare: String,
    avatar_path: String,
    splash_path: String,
    note: String,
}

#[derive(Serialize)]
struct DexSkin {
    id: String,
    char_id: String,
    name_cn: String,
    name_en: String,
    rare: String,
    kind: String,
    image_path: String,
    note: String,
    /// enigma 的 gainApproach：0=初始服装 1=塑造立绘 >=2 可购买
    gain: String,
}

fn dex_items_sync() -> Result<Vec<DexItem>, String> {
    let (idx, rows) = read_table("items.csv")?;
    let icons = data_dir().join("icons");
    Ok(rows
        .into_iter()
        .map(|r| {
            let id = cell(&r, &idx, "id");
            let mut icon_path = String::new();
            if !id.is_empty() {
                let p = icons.join(format!("{id}.png"));
                if p.is_file() {
                    icon_path = p.display().to_string();
                }
            }
            DexItem {
                id,
                ty: cell(&r, &idx, "type"),
                name_cn: cell(&r, &idx, "name_cn"),
                name_en: cell(&r, &idx, "name_en"),
                rare: cell(&r, &idx, "rare"),
                category: cell(&r, &idx, "category"),
                group: cell(&r, &idx, "group"),
                icon: cell(&r, &idx, "icon"),
                icon_path,
                note: cell(&r, &idx, "note"),
            }
        })
        .collect())
}

fn dex_chars_sync() -> Result<Vec<DexChar>, String> {
    let (idx, rows) = read_table("characters.csv")?;
    let chars = data_dir().join("chars");
    Ok(rows
        .into_iter()
        .map(|r| {
            let id = cell(&r, &idx, "id");
            let mut avatar_path = String::new();
            let mut splash_path = String::new();
            if !id.is_empty() {
                let a = chars.join(format!("{id}.png"));
                if a.is_file() {
                    avatar_path = a.display().to_string();
                }
                let s = chars.join(format!("{id}_splash.png"));
                if s.is_file() {
                    splash_path = s.display().to_string();
                }
            }
            DexChar {
                id,
                name_cn: cell(&r, &idx, "name_cn"),
                name_en: cell(&r, &idx, "name_en"),
                rare: cell(&r, &idx, "rare"),
                avatar_path,
                splash_path,
                note: cell(&r, &idx, "note"),
            }
        })
        .collect())
}

fn dex_skins_sync() -> Result<Vec<DexSkin>, String> {
    let (idx, rows) = read_table("skins.csv")?;
    let chars = data_dir().join("chars");
    Ok(rows
        .into_iter()
        .map(|r| {
            let id = cell(&r, &idx, "id");
            let mut image_path = String::new();
            let img = cell(&r, &idx, "image");
            if !img.is_empty() {
                let p = chars.join(format!("skin_{img}.png"));
                if p.is_file() {
                    image_path = p.display().to_string();
                }
            }
            DexSkin {
                id,
                char_id: cell(&r, &idx, "char_id"),
                name_cn: cell(&r, &idx, "name_cn"),
                name_en: cell(&r, &idx, "name_en"),
                rare: cell(&r, &idx, "rare"),
                kind: cell(&r, &idx, "kind"),
                image_path,
                note: cell(&r, &idx, "note"),
                gain: cell(&r, &idx, "gain"),
            }
        })
        .collect())
}

#[derive(Serialize)]
struct DexPsy {
    id: String,
    name_cn: String,
    name_en: String,
    rare: String,
    icon_path: String,
    /// 1 = 增幅素材（饕餮/贪欲），可重复发放；0 = 正常心相（唯一）
    material: String,
}

#[derive(Serialize)]
struct DexChapter {
    id: String,
    code: String,
    name_cn: String,
}

#[derive(Serialize)]
struct DexStage {
    id: String,
    chapter_id: String,
    code: String,
    name_cn: String,
    name_en: String,
}

fn dex_psy_sync() -> Result<Vec<DexPsy>, String> {
    let (idx, rows) = read_table("psycubes.csv")?;
    let dir = data_dir().join("psycubes");
    Ok(rows
        .into_iter()
        .map(|r| {
            let id = cell(&r, &idx, "id");
            let icon = cell(&r, &idx, "icon");
            let mut icon_path = String::new();
            if !icon.is_empty() {
                let p = dir.join(format!("{icon}.png"));
                if p.is_file() {
                    icon_path = p.display().to_string();
                }
            }
            DexPsy {
                id,
                name_cn: cell(&r, &idx, "name_cn"),
                name_en: cell(&r, &idx, "name_en"),
                rare: cell(&r, &idx, "rare"),
                icon_path,
                material: cell(&r, &idx, "material"),
            }
        })
        .collect())
}

fn dex_chapter_sync() -> Result<Vec<DexChapter>, String> {
    let (idx, rows) = read_table("chapters.csv")?;
    Ok(rows
        .into_iter()
        .map(|r| DexChapter {
            id: cell(&r, &idx, "id"),
            code: cell(&r, &idx, "code"),
            name_cn: cell(&r, &idx, "name_cn"),
        })
        .collect())
}

fn dex_stage_sync() -> Result<Vec<DexStage>, String> {
    let (idx, rows) = read_table("stages.csv")?;
    Ok(rows
        .into_iter()
        .map(|r| DexStage {
            id: cell(&r, &idx, "id"),
            chapter_id: cell(&r, &idx, "chapter_id"),
            code: cell(&r, &idx, "code"),
            name_cn: cell(&r, &idx, "name_cn"),
            name_en: cell(&r, &idx, "name_en"),
        })
        .collect())
}

// ────────────────────────────── Tauri 命令（全部 async）───────────────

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
    blocking(move || Ok(rfd::FileDialog::new().set_title(&prompt).pick_folder().map(|p| p.display().to_string()))).await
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
                    c.encode_utf8(&mut b).bytes().map(|x| format!("%{x:02X}")).collect()
                }
            })
            .collect();
        http_get_json(&app, &format!("/api/heroes?token={t}&player_uid={player_uid}"))
    })
    .await
}

#[tauri::command]
async fn gm_exec(app: AppHandle, player_uid: String, command: String) -> CmdResult<serde_json::Value> {
    blocking(move || {
        auto_backup(&app, "GM 操作前")?;
        gm_exec_sync(&app, &player_uid, &command)
    })
    .await
}

#[derive(Serialize)]
struct BatchResult {
    command: String,
    retcode: i64,
    message: String,
}

fn gm_batch_sync(app: &AppHandle, uid: &str, cmds: &[String]) -> Vec<BatchResult> {
    // 备份失败 → 直接中止，不执行任何 GM 命令（避免"以为有备份其实没有"）
    if let Err(e) = auto_backup(app, "批量 GM 前") {
        return vec![BatchResult {
            command: "(自动备份)".to_string(),
            retcode: -1,
            message: format!("自动备份失败，已中止本次 GM 操作：{e}"),
        }];
    }
    let mut out = Vec::new();
    for c in cmds {
        match gm_exec_sync(app, uid, c) {
            Ok(v) => out.push(BatchResult {
                command: c.clone(),
                retcode: v.get("retcode").and_then(|x| x.as_i64()).unwrap_or(-1),
                message: v
                    .get("message")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string(),
            }),
            Err(e) => out.push(BatchResult {
                command: c.clone(),
                retcode: -1,
                message: e,
            }),
        }
    }
    out
}

/// 批量执行（逐条顺序发送，返回每条结果）
#[tauri::command]
async fn gm_batch(app: AppHandle, player_uid: String, commands: Vec<String>) -> CmdResult<Vec<BatchResult>> {
    blocking(move || Ok(gm_batch_sync(&app, &player_uid, &commands))).await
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

// ── 存档备份 ──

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

/// 前端渲染异常落盘，方便用户反馈问题
#[tauri::command]
async fn log_ui_crash(text: String) -> CmdResult<()> {
    let dir = exe_dir().join("logs");
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("ui-crash.log");
    let line = format!("===== {} =====\n{}\n", chrono_like_now(), text);
    let _ = fs::OpenOptions::new().create(true).append(true).open(&path).and_then(|mut f| {
        use std::io::Write as _;
        f.write_all(line.as_bytes())
    });
    Ok(())
}

#[tauri::command]
async fn dex_data_dir() -> CmdResult<String> {
    Ok(data_dir().display().to_string())
}

// ── 库存读取 / 邮件发放 ──

/// 读账号内角色的洞悉等级（heroes.rank）；MUIP 的 /api/heroes 不含该字段
#[tauri::command]
async fn hero_ranks(app: AppHandle, player_uid: i64) -> CmdResult<Vec<(i32, i32, i32)>> {
    blocking(move || {
        let path = db_file(&app)?;
        let conn = rusqlite::Connection::open(&path).map_err(|e| format!("打开数据库失败: {e}"))?;
        let _ = conn.busy_timeout(Duration::from_secs(5));
        let mut st = conn
            .prepare("SELECT hero_id, COALESCE(rank,1), COALESCE(level,1) FROM heroes WHERE user_id=?1")
            .map_err(|e| format!("查询 heroes 失败: {e}"))?;
        let rows = st
            .query_map([player_uid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| format!("读取 heroes 失败: {e}"))?;
        Ok(rows.filter_map(Result::ok).collect())
    })
    .await
}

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
    let mut cmd = Command::new("cmd");
    cmd.args(["/C", "start", "", &url]);
    let _ = no_window(&mut cmd).spawn();
    Ok(())
}

fn main() {
    let settings = load_settings();
    tauri::Builder::default()
        .manage(AppState {
            runtime: Mutex::new(Runtime::default()),
            settings: Mutex::new(settings),
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                let children: Vec<(String, Child)> = {
                    match window.app_handle().try_state::<AppState>() {
                        Some(state) => {
                            let mut rt = state.runtime.lock().unwrap_or_else(|e| e.into_inner());
                            std::mem::take(&mut rt.children)
                        }
                        None => Vec::new(),
                    }
                };
                for (_, mut child) in children {
                    let _ = child.kill();
                    let _ = child.wait();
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
            hero_ranks,
            equip_delete,
            equip_set,
            send_mail
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
