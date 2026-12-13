use serde::Serialize;
use std::{fs, path::PathBuf};
use tauri::AppHandle;

use crate::{
    dex::{cell, data_dir, read_table},
    state::{settings_of, stamp_name},
};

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
pub(crate) struct PoolEntry {
    pub(crate) id: String,
    /// 同名多池时的候选 id
    pub(crate) cand: Vec<i32>,
    /// 自动消歧后选定的 pool id（空 = 服务端无此池）
    pub(crate) pick: String,
    /// 消歧说明：复刻·原池 / 同期同名 N 个 / 服务端无此池
    pub(crate) pnote: String,
    pub(crate) major: String,
    pub(crate) version: String,
    pub(crate) ptype: String,
    pub(crate) name_cn: String,
    pub(crate) name_en: String,
    pub(crate) start: String,
    pub(crate) end: String,
    pub(crate) up: String,
    pub(crate) cover_path: String,
}

/// 从本地 data/pools.csv 读卡池目录（含版本、封面、候选 id）
pub(crate) fn pools_catalog_sync() -> Result<Vec<PoolEntry>, String> {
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
pub(crate) struct PoolsConfig {
    pub(crate) ids: Vec<i32>,
    pub(crate) toml_path: String,
    /// 是否找到 permanent_pool_ids 这一行
    pub(crate) found: bool,
}

pub(crate) fn pools_get_sync(app: &AppHandle) -> Result<PoolsConfig, String> {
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

pub(crate) fn pools_save_sync(app: &AppHandle, ids: Vec<i32>) -> Result<String, String> {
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
    let stamp = stamp_name();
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
