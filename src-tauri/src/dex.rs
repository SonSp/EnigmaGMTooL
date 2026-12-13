use serde::Serialize;
use std::{collections::HashMap, fs, path::PathBuf};

use crate::state::exe_dir;

/// 数据目录：优先 exe 同级 data，其次上一级 data（开发态）
pub(crate) fn data_dir() -> PathBuf {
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
pub(crate) fn read_table(name: &str) -> Result<(HashMap<String, usize>, Vec<Vec<String>>), String> {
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

pub(crate) fn cell(row: &[String], idx: &HashMap<String, usize>, key: &str) -> String {
    idx.get(key)
        .and_then(|i| row.get(*i))
        .cloned()
        .unwrap_or_default()
        .trim()
        .to_string()
}

#[derive(Serialize)]
pub(crate) struct DexItem {
    pub(crate) id: String,
    pub(crate) ty: String,
    pub(crate) name_cn: String,
    pub(crate) name_en: String,
    pub(crate) rare: String,
    pub(crate) category: String,
    pub(crate) group: String,
    pub(crate) icon: String,
    pub(crate) icon_path: String,
    pub(crate) note: String,
}

#[derive(Serialize)]
pub(crate) struct DexChar {
    pub(crate) id: String,
    pub(crate) name_cn: String,
    pub(crate) name_en: String,
    pub(crate) rare: String,
    pub(crate) avatar_path: String,
    pub(crate) splash_path: String,
    pub(crate) note: String,
}

#[derive(Serialize)]
pub(crate) struct DexSkin {
    pub(crate) id: String,
    pub(crate) char_id: String,
    pub(crate) name_cn: String,
    pub(crate) name_en: String,
    pub(crate) rare: String,
    pub(crate) kind: String,
    pub(crate) image_path: String,
    pub(crate) note: String,
    /// enigma 的 gainApproach：0=初始服装 1=塑造立绘 >=2 可购买
    pub(crate) gain: String,
}

#[derive(Serialize)]
pub(crate) struct DexPsy {
    pub(crate) id: String,
    pub(crate) name_cn: String,
    pub(crate) name_en: String,
    pub(crate) rare: String,
    pub(crate) icon_path: String,
    /// 1 = 增幅素材（饕餮/贪欲），可重复发放；0 = 正常心相（唯一）
    pub(crate) material: String,
}

#[derive(Serialize)]
pub(crate) struct DexChapter {
    pub(crate) id: String,
    pub(crate) code: String,
    pub(crate) name_cn: String,
}

#[derive(Serialize)]
pub(crate) struct DexStage {
    pub(crate) id: String,
    pub(crate) chapter_id: String,
    pub(crate) code: String,
    pub(crate) name_cn: String,
    pub(crate) name_en: String,
}

pub(crate) fn dex_items_sync() -> Result<Vec<DexItem>, String> {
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

pub(crate) fn dex_chars_sync() -> Result<Vec<DexChar>, String> {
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

pub(crate) fn dex_skins_sync() -> Result<Vec<DexSkin>, String> {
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

pub(crate) fn dex_psy_sync() -> Result<Vec<DexPsy>, String> {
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

pub(crate) fn dex_chapter_sync() -> Result<Vec<DexChapter>, String> {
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

pub(crate) fn dex_stage_sync() -> Result<Vec<DexStage>, String> {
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
