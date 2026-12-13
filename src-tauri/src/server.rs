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
use tauri::{AppHandle, Manager};

use crate::{
    backup::backup_create,
    state::{
        exe_dir, no_window, settings_of, stamp_name, strip_ansi, AppState, ExeState, PortState,
        Ports, Probe, ProcState, Settings, Status, SERVER_EXES, SERVER_KEYS,
    },
};

type ListenMap = HashMap<u16, u32>;

static LISTEN_CACHE: OnceLock<Mutex<(Instant, ListenMap)>> = OnceLock::new();
static NAME_CACHE: OnceLock<Mutex<HashMap<u32, (Instant, String)>>> = OnceLock::new();

pub(crate) fn scan_listening() -> ListenMap {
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
    let cell = LISTEN_CACHE.get_or_init(|| {
        Mutex::new((Instant::now() - Duration::from_secs(60), ListenMap::new()))
    });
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
    if let Some((ts, n)) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&pid) {
        if ts.elapsed() < Duration::from_secs(30) {
            return n.clone();
        }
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
    cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(pid, (Instant::now(), name.clone()));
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

/// 等待 sdkserver 就绪；若检测到数据库 rescue，自动延长超时并等 DB rescue complete 后再放行
fn wait_port_with_rescue(
    port: u16,
    log_path: &Path,
    normal_timeout: Duration,
    rescue_timeout: Duration,
) -> bool {
    let start = Instant::now();
    let mut deadline = start + normal_timeout;
    let mut rescue_seen = false;
    while Instant::now() < deadline {
        let log_text = fs::read_to_string(log_path).unwrap_or_default();
        if !rescue_seen && log_text.contains("starting database rescue") {
            rescue_seen = true;
            deadline = start + rescue_timeout;
        }
        if scan_listening().contains_key(&port)
            && (!rescue_seen || log_text.contains("DB rescue complete"))
        {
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

fn config_value<'a>(root: &'a toml::Value, table: &str, key: &str) -> Option<&'a toml::Value> {
    root.get(table).and_then(|t| t.get(key))
}

fn num(v: Option<&toml::Value>) -> Option<u16> {
    v.and_then(|v| v.as_integer())
        .and_then(|i| u16::try_from(i).ok())
}

pub(crate) fn read_config(server_dir: &Path) -> Option<(Ports, String, String)> {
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

pub(crate) fn ports_of(settings: &Settings) -> Ports {
    read_config(Path::new(&settings.server_dir))
        .map(|(p, _, _)| p)
        .unwrap_or_default()
}

pub(crate) fn probe_inner(settings: &Settings) -> Probe {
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
        let mut mtimes = Vec::new();
        for name in SERVER_EXES {
            let exe_path = server_dir.join(name);
            let present = exe_path.is_file();
            if !present {
                errors.push(format!("缺少 {name}"));
            } else if let Ok(md) = fs::metadata(&exe_path) {
                if let Ok(t) = md.modified() {
                    mtimes.push(t);
                }
            }
            exes.push(ExeState {
                name: name.to_string(),
                present,
            });
        }
        if mtimes.len() == SERVER_EXES.len() {
            if let (Some(min_t), Some(max_t)) = (mtimes.iter().min(), mtimes.iter().max()) {
                if max_t.duration_since(*min_t).unwrap_or_default() > Duration::from_secs(600) {
                    warnings.push(
                        "三个服务端程序修改时间相差超过 10 分钟，请确认三者来自同一版本编译，避免数据库 rescue 冲突".into(),
                    );
                }
            }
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
                if let Ok(text) = fs::read_to_string(server_dir.join("config.toml")) {
                    if let Ok(root) = toml::from_str::<toml::Value>(&text) {
                        if let Some(arr) = root
                            .get("activity")
                            .and_then(|a| a.get("schedule"))
                            .and_then(|s| s.as_array())
                        {
                            let mut prev: Option<i64> = None;
                            for entry in arr {
                                if let Some(id) = entry.get("id").and_then(|v| v.as_integer()) {
                                    if let Some(p_id) = prev {
                                        if id <= p_id {
                                            errors.push(format!(
                                                "config.toml [activity].schedule 未按 id 严格升序（{p_id} 后出现 {id}），sdkserver 将无法启动"
                                            ));
                                            break;
                                        }
                                    }
                                    prev = Some(id);
                                }
                            }
                        }
                    }
                }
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

pub(crate) fn status_sync(app: &AppHandle) -> Status {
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
    let proc_running = procs.iter().any(|p| p.running);
    let session = rt.session_dir.as_ref().map(|p| p.display().to_string());
    drop(rt);

    let port_list = port_states(ports);
    let running = proc_running || port_list.iter().any(|p| p.listening);
    let health = if port_list.iter().any(|p| p.port == ports.muip && p.listening) {
        crate::gm::query_health(app)
    } else {
        None
    };

    Status {
        running,
        session_dir: session,
        procs,
        ports: port_list,
        health,
    }
}

fn cleanup_children(state: &AppState) {
    let children: Vec<(String, Child)> = {
        let mut rt = state.runtime.lock().unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut rt.children)
    };
    for (_, mut child) in children {
        let _ = child.kill();
        let _ = child.wait();
    }
}

pub(crate) fn start_sync(app: &AppHandle) -> Result<String, String> {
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
    let session = log_root.join(stamp_name());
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
        let mut child = match no_window(&mut cmd).spawn() {
            Ok(c) => c,
            Err(e) => {
                cleanup_children(&state);
                return Err(format!("启动 {exe} 失败: {e}"));
            }
        };

        if let Some(out) = child.stdout.take() {
            pump(out, session.join(format!("{key}.log")));
        }
        if let Some(err) = child.stderr.take() {
            pump(err, session.join(format!("{key}.err.log")));
        }
        state
            .runtime
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .children
            .push((key.to_string(), child));

        let ready_port = match idx {
            0 => probe.ports.sdk,
            1 => probe.ports.game,
            _ => probe.ports.muip,
        };
        let ready = if idx == 0 {
            wait_port_with_rescue(
                ready_port,
                &session.join(format!("{key}.log")),
                Duration::from_secs(20),
                Duration::from_secs(120),
            )
        } else {
            let timeout = if idx == 1 { 40 } else { 20 };
            wait_port(ready_port, Duration::from_secs(timeout))
        };
        if !ready {
            cleanup_children(&state);
            return Err(format!(
                "{key} 启动后端口 {ready_port} 超时未监听，请查看日志：{}",
                session.display()
            ));
        }
    }
    Ok(session.display().to_string())
}

pub(crate) fn restart_sync(app: &AppHandle) -> Result<String, String> {
    stop_sync(app)?;
    thread::sleep(Duration::from_millis(500));
    start_sync(app)
}

pub(crate) fn stop_sync(app: &AppHandle) -> Result<Option<String>, String> {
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

pub(crate) fn tail_sync(app: &AppHandle, which: &str, lines: usize) -> String {
    if !SERVER_KEYS.contains(&which) {
        return String::new();
    }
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

pub(crate) fn launch_game_sync(app: &AppHandle) -> Result<String, String> {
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
