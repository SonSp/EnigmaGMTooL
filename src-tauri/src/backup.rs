use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::AppHandle;

use crate::{
    db::db_file,
    server::{ports_of, scan_listening},
    state::{exe_dir, now_ms, settings_of, stamp_name},
};

#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct BackupMeta {
    pub(crate) file: String,
    pub(crate) created_at: i64,
    pub(crate) note: String,
    pub(crate) size: u64,
    pub(crate) heroes: i64,
    pub(crate) items: i64,
    pub(crate) equips: i64,
    pub(crate) users: i64,
    /// 各章已通关关数，如 "101:16,102:15,105:21"
    #[serde(default)]
    pub(crate) chapters: String,
    /// 关键快照标记（不再仅靠中文备注关键词判断）
    #[serde(default)]
    pub(crate) pinned: bool,
}

pub(crate) fn backup_dir() -> PathBuf {
    let dir = exe_dir().join("backups");
    let _ = fs::create_dir_all(&dir);
    dir
}

/// 防止路径遍历：仅允许单层普通文件名
fn safe_backup_path(file: &str) -> Result<PathBuf, String> {
    let mut comps = Path::new(file).components();
    match (comps.next(), comps.next()) {
        (Some(std::path::Component::Normal(_)), None) => Ok(backup_dir().join(file)),
        _ => Err("非法的备份文件名".into()),
    }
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

pub(crate) fn backup_create(app: &AppHandle, note: &str) -> Result<BackupMeta, String> {
    backup_create_with_pin(app, note, false)
}

fn backup_create_with_pin(
    app: &AppHandle,
    note: &str,
    pinned: bool,
) -> Result<BackupMeta, String> {
    let src = db_file(app)?;
    let dir = backup_dir();
    let stamp = stamp_name();
    let base = format!("sonetto-{stamp}.db");
    let mut dst = dir.join(&base);
    let mut n = 1;
    while dst.exists() {
        dst = dir.join(format!("sonetto-{stamp}-{n}.db"));
        n += 1;
    }
    // 一致性快照：优先 VACUUM INTO（带 busy_timeout，不会拷到写了一半的页）
    let vacuum_res: Result<(), String> = (|| {
        let conn = rusqlite::Connection::open_with_flags(
            &src,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(|e| e.to_string())?;
        let _ = conn.busy_timeout(Duration::from_secs(5));
        let target = dst.display().to_string();
        conn.execute("VACUUM INTO ?1", rusqlite::params![target])
            .map_err(|e| e.to_string())?;
        Ok(())
    })();
    if let Err(vacuum_err) = vacuum_res {
        let wal_exists = PathBuf::from(format!("{}-wal", src.display())).exists();
        if wal_exists {
            return Err(format!(
                "一致性快照失败（WAL 模式下禁止直接复制主库）: {vacuum_err}"
            ));
        }
        fs::copy(&src, &dst).map_err(|e| format!("复制存档失败: {e}"))?;
    }
    // 校验：坏备份直接报错，而不是静默存一份废档
    if !db_integrity_ok(&dst) {
        let _ = fs::remove_file(&dst);
        return Err("备份校验失败（integrity_check 未通过），已删除该备份".into());
    }
    let (h, i, e, u) = db_stats(&dst);
    let meta = BackupMeta {
        file: dst
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string(),
        created_at: now_ms(),
        note: note.to_string(),
        size: dst.metadata().map(|m| m.len()).unwrap_or(0),
        heroes: h,
        items: i,
        equips: e,
        users: u,
        chapters: db_chapter_progress(&dst),
        pinned,
    };
    let _ = fs::write(
        dir.join(format!("{}.json", meta.file)),
        serde_json::to_string_pretty(&meta).unwrap_or_default(),
    );
    prune_backups(app);
    Ok(meta)
}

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
    let Ok(rows) = rows else {
        return String::new();
    };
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
        let note = meta
            .get("note")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let ts = meta
            .get("created_at")
            .and_then(|x| x.as_i64())
            .unwrap_or_else(|| {
                p.metadata()
                    .ok()
                    .and_then(|md| md.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0)
            });
        let is_key = meta.get("pinned").and_then(|x| x.as_bool()).unwrap_or(false)
            || note.contains("GM")
            || note.contains("邮件")
            || note.contains("心相")
            || note.contains("洞悉");
        if is_key {
            pinned.push((ts, p));
        } else {
            normal.push((ts, p));
        }
    }

    normal.sort_by_key(|(ts, _)| *ts);
    let over = normal.len().saturating_sub(keep);
    for (_, old) in normal.into_iter().take(over) {
        remove_backup_file(&old);
    }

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

pub(crate) fn backup_list_sync(app: &AppHandle) -> Result<Vec<BackupMeta>, String> {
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
        let file = p
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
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
                    pinned: false,
                }
            });
        meta.file = file;
        out.push(meta);
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(out)
}

pub(crate) fn backup_preview_sync(app: &AppHandle, file: &str) -> Result<BackupMeta, String> {
    let _ = app;
    let p = safe_backup_path(file)?;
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
        pinned: false,
    })
}

pub(crate) fn backup_delete_sync(app: &AppHandle, file: &str) -> Result<(), String> {
    let _ = app;
    let p = safe_backup_path(file)?;
    if !p.is_file() {
        return Err("备份文件不存在".into());
    }
    fs::remove_file(&p).map_err(|e| format!("删除失败: {e}"))?;
    let _ = fs::remove_file(PathBuf::from(format!("{}.json", p.display())));
    Ok(())
}

pub(crate) fn backup_restore_sync(app: &AppHandle, file: &str) -> Result<String, String> {
    let p = safe_backup_path(file)?;
    if !p.is_file() {
        return Err("备份文件不存在".into());
    }
    // 服务端任意端口在跑时禁止恢复：sdkserver / gameserver 均会持有 SQLite
    let ports = ports_of(&settings_of(app));
    let listening = scan_listening();
    if [ports.sdk, ports.game, ports.muip, ports.gm]
        .iter()
        .any(|port| listening.contains_key(port))
    {
        return Err("服务端正在运行（仍有端口处于监听状态），请先停止服务端再恢复存档".into());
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

/// 发邮件 / 批量 GM 前的自动备份（不再吞掉错误）。
/// 失败会重试 3 次，仍失败则写 backups/backup-error.log，并把错误返回给调用方。
pub(crate) fn auto_backup(app: &AppHandle, note: &str) -> Result<(), String> {
    if !settings_of(app).auto_backup {
        return Ok(());
    }
    let mut last = String::new();
    for attempt in 1..=3 {
        match backup_create_with_pin(app, note, true) {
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
