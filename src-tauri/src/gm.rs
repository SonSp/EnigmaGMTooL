use serde::Serialize;
use std::{
    fs,
    io::Write as _,
    path::Path,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::AppHandle;

use crate::{
    backup::auto_backup,
    db::EquipInstance,
    server::read_config,
    state::{exe_dir, settings_of, stamp_name, ServerHealth},
};

pub(crate) fn append_gm_history(line: &str) {
    let dir = exe_dir().join("logs");
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("gm-history.log");
    let entry = format!("[{}] {}\n", stamp_name(), line);
    let _ = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .and_then(|mut f| f.write_all(entry.as_bytes()));
}

static HEALTH_CACHE: OnceLock<Mutex<(Instant, Option<ServerHealth>)>> = OnceLock::new();

fn http_client_with_timeout(secs: u64) -> Result<reqwest::blocking::Client, String> {
    // 必须 no_proxy：本机可能开着系统代理，localhost 不应走代理
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(secs))
        .no_proxy()
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {e}"))
}

fn http_client() -> Result<reqwest::blocking::Client, String> {
    http_client_with_timeout(10)
}

fn encode_query(s: &str) -> String {
    s.chars()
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
        .collect()
}

pub(crate) fn query_health(app: &AppHandle) -> Option<ServerHealth> {
    let cell = HEALTH_CACHE.get_or_init(|| {
        Mutex::new((Instant::now() - Duration::from_secs(60), None))
    });
    {
        let guard = cell.lock().unwrap_or_else(|e| e.into_inner());
        if guard.0.elapsed() < Duration::from_secs(3) {
            return guard.1.clone();
        }
    }
    let res = (|| -> Option<ServerHealth> {
        let (base, _) = muip_base_and_token(app).ok()?;
        let client = reqwest::blocking::Client::builder()
            .timeout(Duration::from_millis(1500))
            .no_proxy()
            .build()
            .ok()?;
        match client.get(format!("{base}/api/status")).send() {
            Ok(resp) => match resp.json::<serde_json::Value>() {
                Ok(v) => {
                    let ok = v.get("retcode").and_then(|x| x.as_i64()) == Some(0);
                    let online = v.get("online").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
                    Some(ServerHealth { ok, online })
                }
                Err(_) => Some(ServerHealth { ok: false, online: 0 }),
            },
            Err(_) => Some(ServerHealth { ok: false, online: 0 }),
        }
    })();
    let mut guard = cell.lock().unwrap_or_else(|e| e.into_inner());
    *guard = (Instant::now(), res.clone());
    res
}

pub(crate) fn fetch_equipment_online(
    app: &AppHandle,
    player_uid: i64,
) -> Option<Vec<EquipInstance>> {
    let (base, token) = muip_base_and_token(app).ok()?;
    let client = http_client_with_timeout(3).ok()?;
    let url = format!(
        "{base}/api/equipment?token={}&player_uid={player_uid}",
        encode_query(&token)
    );
    let resp = client.get(url).send().ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let v: serde_json::Value = resp.json().ok()?;
    let arr = v.get("equipment")?.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let uid = item.get("uid")?.as_i64()?;
        let equip_id = item.get("id")?.as_i64()? as i32;
        let level = item.get("level").and_then(|x| x.as_i64()).unwrap_or(1) as i32;
        let break_lv = item.get("breakLevel").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
        let refine_lv = item.get("refineLevel").and_then(|x| x.as_i64()).unwrap_or(1) as i32;
        out.push(EquipInstance {
            uid,
            equip_id,
            level,
            break_lv,
            refine_lv,
        });
    }
    Some(out)
}

pub(crate) fn muip_base_and_token(app: &AppHandle) -> Result<(String, String), String> {
    let settings = settings_of(app);
    let (ports, token, _db) = read_config(Path::new(&settings.server_dir))
        .ok_or_else(|| "读不到 config.toml，请先选择服务端目录".to_string())?;
    Ok((format!("http://127.0.0.1:{}", ports.muip), token))
}

pub(crate) fn http_get_json(app: &AppHandle, path: &str) -> Result<serde_json::Value, String> {
    let (base, _) = muip_base_and_token(app)?;
    http_client()?
        .get(format!("{base}{path}"))
        .send()
        .map_err(|e| format!("请求 MUIP 失败（服务端是否已启动？）: {e}"))?
        .json::<serde_json::Value>()
        .map_err(|e| format!("解析 MUIP 响应失败: {e}"))
}

pub(crate) fn gm_exec_sync(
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
    let v = resp
        .json::<serde_json::Value>()
        .map_err(|e| format!("解析 GM 响应失败 (HTTP {status}): {e}"))?;
    let trimmed = command.trim();
    if !trimmed.eq_ignore_ascii_case("help") && trimmed != "?" {
        let code = v.get("retcode").and_then(|x| x.as_i64()).unwrap_or(-1);
        let msg = v.get("message").and_then(|x| x.as_str()).unwrap_or("");
        append_gm_history(&format!("GM uid={player_uid} cmd={trimmed} ret={code} msg={msg}"));
    }
    Ok(v)
}

pub(crate) fn gm_help_sync(app: &AppHandle) -> Result<serde_json::Value, String> {
    gm_exec_sync(app, "0", "help")
}

#[derive(Serialize)]
pub(crate) struct BatchResult {
    pub(crate) command: String,
    pub(crate) retcode: i64,
    pub(crate) message: String,
}

pub(crate) fn gm_batch_sync(app: &AppHandle, uid: &str, cmds: &[String]) -> Vec<BatchResult> {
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
