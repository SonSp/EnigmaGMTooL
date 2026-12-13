use serde::{Deserialize, Serialize};
use std::{path::PathBuf, time::Duration};
use tauri::AppHandle;

use crate::{
    backup::auto_backup,
    server::read_config,
    state::{now_ms, settings_of},
};

/// 定位 sonetto.db：优先 config.toml 的 database.path，其次 <server>/db/sonetto.db
pub(crate) fn db_file(app: &AppHandle) -> Result<PathBuf, String> {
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
pub(crate) struct InvRow {
    pub(crate) kind: String,
    pub(crate) id: String,
    pub(crate) quantity: i64,
}

#[derive(Serialize, Default)]
pub(crate) struct Inventory {
    pub(crate) items: Vec<InvRow>,
    pub(crate) currencies: Vec<InvRow>,
    pub(crate) equips: Vec<InvRow>,
    pub(crate) power: Vec<InvRow>,
    pub(crate) insight: Vec<InvRow>,
    /// 已拥有皮肤 id 列表（读 hero_all_skins，这是权威来源）
    pub(crate) skins: Vec<String>,
    /// 已拥有心相实例（uid 用于 `psychube max <uid>`）
    pub(crate) psy_owned: Vec<EquipInstance>,
}

#[derive(Serialize)]
pub(crate) struct EquipInstance {
    pub(crate) uid: i64,
    pub(crate) equip_id: i32,
    pub(crate) level: i32,
    pub(crate) break_lv: i32,
    pub(crate) refine_lv: i32,
}

pub(crate) fn inv_sync(app: &AppHandle, uid: i64) -> Result<Inventory, String> {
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

    // 心相：服务端在线时优先走 /api/equipment，离线或失败时自动回退直读 SQLite
    if let Some(online_equips) = crate::gm::fetch_equipment_online(app, uid) {
        let mut counts: std::collections::BTreeMap<i32, i64> = std::collections::BTreeMap::new();
        for eq in &online_equips {
            *counts.entry(eq.equip_id).or_insert(0) += 1;
        }
        inv.equips = counts
            .into_iter()
            .map(|(id, quantity)| InvRow {
                kind: "equipment".into(),
                id: id.to_string(),
                quantity,
            })
            .collect();
        inv.psy_owned = online_equips;
    } else {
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
    }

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
pub(crate) struct MailLine {
    pub(crate) kind: i32,
    pub(crate) id: i32,
    pub(crate) count: i32,
}

/// 往 user_mails 插一封带附件的邮件（玩家进邮箱一次领取全部）
pub(crate) fn send_mail_sync(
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

    let mail_id = conn.last_insert_rowid();
    crate::gm::append_gm_history(&format!(
        "MAIL uid={uid} id={mail_id} items={} title={title}",
        lines.len()
    ));
    Ok(mail_id)
}

/// 删除一个心相实例（被角色装备中的不允许删）
pub(crate) fn equip_delete_sync(app: &AppHandle, uid: i64, player_id: i64) -> Result<(), String> {
    let path = db_file(app)?;
    let conn = rusqlite::Connection::open(&path).map_err(|e| format!("打开数据库失败: {e}"))?;
    let _ = conn.busy_timeout(Duration::from_secs(5));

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
    crate::gm::append_gm_history(&format!("EQUIP_DEL uid={player_id} equip_uid={uid}"));
    Ok(())
}

/// 修改心相实例的等级 / 突破 / 精炼（enigma 只有 `psychube max`，没有单项命令，故走 DB）
#[allow(clippy::too_many_arguments)]
pub(crate) fn equip_set_sync(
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
    crate::gm::append_gm_history(&format!(
        "EQUIP_SET uid={player_id} equip_uid={uid} lv={level} brk={break_lv} ref={refine_lv}"
    ));
    Ok(())
}
