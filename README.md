# EnigmaGMTooL

[English](README.md) | [简体中文](README_CN.md)

A desktop manager for **enigma**, a reverse-engineered private server for *Reverse: 1999*.

Start and stop the server with one click, run GM commands from a real UI, browse item / character /
psychube catalogs, grant resources in bulk, back up saves, and manage banners.

> Built for **your own self-hosted server**. Not affiliated with the game publisher or the enigma upstream project.

---

## Requirements

| | |
|---|---|
| OS | Windows 10 / 11 (64-bit) |
| WebView2 | Included in Windows 11; on Windows 10 install the [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) if missing |
| Server | A working enigma server (`sdkserver.exe`, `gameserver.exe`, `muipserver.exe`, `config.toml`, `data`) |

No .NET, Python or Rust runtime required — the app ships as a single executable.

---

## Quick start

1. Download `EnigmaGMTooL-windows-x64.zip` from [Releases](../../releases) and extract it anywhere writable
2. Run `EnigmaGMTooL.exe`
3. The first launch shows a short guide:
   - pick the **server folder** (the one holding `gameserver.exe`, `config.toml` and `data`)
   - pick the **client folder** (the one holding `reverse1999.exe` and the patched `launcher.exe`)
4. Click **Start server** and wait for all four port indicators to turn green
5. Click **Launch game** — a UAC prompt appears because the patch needs administrator rights

Settings live in `settings.json` next to the executable, logs in `logs\`, save backups in `backups\`.

---

## Optional artwork pack

Character **full-body art** (135 images) and **outfit art** (269 images) are kept out of the main
download and shipped as the `assets-art.zip` release asset (~174 MB).

1. Download `assets-art.zip` from the same release
2. **Extract it into the `data` folder** — it adds files under `data\chars\`
3. Restart the app

Without it the app shows “No artwork” placeholders; every other feature is unaffected.

---

## Features

| Page | What it does |
|---|---|
| **Launch** | Start / stop every server process (including ones started outside the app), launch the game, inspect port usage, follow live logs with ANSI codes stripped |
| **GM Console** | Clear stages (single / whole chapter / all main chapters), grant materials by type, edit character stats, run arbitrary commands; destructive actions sit behind a three-step confirmation |
| **Items** | 226 materials and currencies with icons, Chinese plus official English names, rarity and **current owned amount**; multi-select and bulk grant |
| **Characters** | 143 characters (incl. 8 unreleased on global), avatar + full artwork + outfits; ownership and portray art clearly marked |
| **Psychubes** | 112 five- and six-star psychubes; “My psychubes” lists level / break / refine with per-item editing and deletion |
| **My Roster** | Reads the account’s characters and lets you edit level, resonance and portray |
| **Save data** | Manual backup, restore (refused while the server runs), automatic backup before mail and batch GM |
| **Banners** | 198 historical banners grouped by major then minor version, with official cover art; tick the ones you want and write them back to `config.toml` |

The UI ships in **Chinese / English** with **dark / light** themes.

---

## How grants are delivered

| Content | Channel |
|---|---|
| Items / currencies / psychubes / power | **In-game mail** — a single mail carries everything; open the mailbox and press “Claim all”. Mail is only pulled when the game **returns to the main menu and enters the world again**. Need it instantly? Choose **Direct grant** instead. |
| Characters / outfits | Direct GM command |

Every grant asks for a second confirmation; wholly destructive actions need three.

---

## Data folder

Everything under `data/` is plain CSV plus images — open it in Excel and edit freely:

```
data/
├─ items.csv        id,type,name_cn,name_en,rare,category,group,icon,note
├─ characters.csv   id,name_cn,name_en,rare,avatar,splash,skins,note
├─ skins.csv        id,char_id,char_cn,name_cn,name_en,rare,kind,image,note,gain
├─ psycubes.csv     id,name_cn,name_en,rare,icon,material
├─ stages.csv       id,chapter_id,code,name_cn,name_en
├─ chapters.csv     id,code,name_cn,name_orig
├─ pools.csv        id,cand,pick,pnote,major,version,ptype,name_cn,name_en,start,end,up,cover
├─ icons/           item icons, {id}.png
├─ psycubes/        psychube icons, {id}.png
├─ chars/           avatars {id}.png (artwork lives in assets-art.zip)
└─ pool_covers/     banner covers, p{n}.jpg
```

- `id` must be a real server id; `type` is `item` / `currency` / `equipment` / …
- `rare` is a number **1–6**, rendered as stars
- `material=1` marks enhancement material (repeatable); `0` means a unique psychube
- Missing icons fall back to a placeholder — nothing breaks

Edit the CSVs and restart the app; no rebuild needed.

---

## FAQ

**A port is already in use?**
The launch page lists the owning process name and PID. **Stop all** terminates whatever holds those
ports — including processes the app did not start.

**Login keeps returning 401?**
enigma rotates the token on every successful login while the client does not persist it. After a
disconnect, sign in again with the e-mail option to get a fresh token.

**Mail was sent but nothing shows up in game?**
Mail is only pulled when you re-enter the world — go back to the main menu and enter the game again.
For instant delivery use **Direct grant**.

**Restoring a save fails?**
Stop the server first. The app automatically backs up the current save before restoring.

**Banner or config changes have no effect?**
Edits to `config.toml` require a **server restart**.

---

## Build from source

```powershell
# Prerequisites: Node.js 18+, Rust (MSVC toolchain), WebView2
npm install
npm run tauri:build        # runs `tsc --noEmit` first, then bundles
# output: src-tauri/target/release/enigma-launcher.exe
```

> If `NODE_OPTIONS` carries a preload script that prints to stdout, clear it first
> (`cmd /c "set NODE_OPTIONS=&& npm install"`), otherwise esbuild’s version probe fails.

Pushing a `v*` tag triggers `.github/workflows/release.yml`, which builds the executable and attaches
`EnigmaGMTooL-windows-x64.zip` to the release.

---

## Disclaimer

- For **personal, self-hosted** use only. Commercial use is prohibited.
- Not affiliated with or endorsed by the game publisher (Bluepoch) or the enigma upstream project.
- This repository contains **no server binaries** and no game patches.
- Names and icons under `data/` belong to their respective rights holders and are used for local
  catalog display only. If redistribution is restricted where you live, delete the image files —
  the app still works.
- You are responsible for anything you change in your save. Use the **Save data** page.

## License

[GPL-3.0](LICENSE)
