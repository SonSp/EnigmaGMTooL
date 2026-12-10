# EnigmaGMTooL

English | [简体中文](README_CN.md)

A desktop management tool for **enigma**, a server implementation for *Reverse: 1999*.

It provides server process management, a GM command console, item and character catalogs,
bulk resource delivery, save backups and banner configuration, reducing the need to hand-edit
configuration files and the database.

> This is an independent tool. It is not affiliated with or endorsed by the game developer or the enigma upstream project.

---

## Screenshots

| Launch | First-run setup |
| :---: | :---: |
| ![Launch](docs/screenshots/launch.png) | ![Onboarding](docs/screenshots/onboarding.png) |

| Items | Characters | Psychubes |
| :---: | :---: | :---: |
| ![Items](docs/screenshots/items.png) | ![Characters](docs/screenshots/characters.png) | ![Psychubes](docs/screenshots/psychubes.png) |

## 1. Scope

This tool does not include the server itself. It requires an **already deployed enigma server**.

It is a graphical front-end for the GM capabilities that enigma already provides: no server code is
modified, and all operations go through its HTTP API, the GM bridge, or the local database.

Upstream project: https://github.com/yoncodes/enigma

| Item | Requirement |
|---|---|
| Operating system | Windows 10 / 11 (64-bit) |
| Runtime | WebView2 Runtime (included in Windows 11; install it on Windows 10 if missing) |
| Server | Deployed enigma server; the directory must contain `sdkserver.exe`, `gameserver.exe`, `muipserver.exe`, `config.toml` and `data` |
| Client | Patched game client; the directory must contain `reverse1999.exe` and `launcher.exe` |

The application is distributed as a single executable and requires no .NET, Python or Rust runtime.

---

## 2. Installation and first-run configuration

1. Download `EnigmaGMTooL-windows-x64.zip` from the Releases page and extract it into a writable directory.
2. Start `EnigmaGMTooL.exe`. A configuration guide appears on first launch.
3. Specify the server directory and the client directory. The application validates both and parses `config.toml`.
4. Select **Start server** and wait until all four port indicators report ready.
5. Select **Launch game**. This requires administrator privileges and raises a UAC prompt.

Settings are stored in `settings.json` beside the executable, logs in `logs\`, and save backups in `backups\`.

---

## 3. Optional artwork pack

Character artwork (135 images) and outfit artwork (269 images) are large and therefore not bundled
with the main package. They are published as `assets-art.zip` (approximately 174 MB) in the same release.

Installation:

1. Download `assets-art.zip`.
2. Extract it into the application's `data` directory; files are added under `data\chars\`.
3. Restart the application.

Without the pack, the interface displays placeholders in the corresponding positions; all other
functionality is unaffected.

---

## 4. Features

| Module | Description |
|---|---|
| Launch | Start and stop server processes (including instances not started by this application), launch the client, inspect port usage, follow logs in real time (ANSI control sequences are stripped) |
| GM Console | Stage clearing (single stage, whole chapter or all main chapters), material delivery by type, character stat editing, arbitrary command execution; destructive actions require three-step confirmation |
| Items | 226 materials and currencies with icons, Chinese and English names, rarity and current owned quantity; multi-select bulk delivery |
| Characters | 143 characters (including 8 not yet released on the global client) with avatar, artwork and outfits, plus ownership and portray-art indicators |
| Psychubes | 112 five- and six-star psychubes; “My psychubes” supports per-item level, break and refine editing, and removal of duplicate instances |
| My Roster | Reads the account's characters and edits level, resonance and portray level |
| Save data | Manual backup and restore (restore is blocked while the server runs); automatic backup before mail delivery or batch GM |
| Banners | 198 historical banners grouped by major and minor version with official cover art; selections are written back to `config.toml` |

The interface is available in Chinese and English, with dark and light themes.

---

## 5. Delivery channels

| Content | Channel |
|---|---|
| Items, currencies, psychubes, power items | In-game mail. A single mail can carry the full payload; claim it with “Claim all” in the mailbox. Mail is delivered when the server is re-entered, so it appears only after returning to the main menu and entering the world again. For immediate delivery, use **Direct grant** |
| Characters, outfits | Direct GM command |

Every delivery requires a second confirmation; destructive actions require three.

---

## 6. Data directory

All files under `data/` are standard CSV files and image assets and can be edited with any spreadsheet application:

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
├─ chars/           character avatars, {id}.png (artwork is provided in assets-art.zip)
└─ pool_covers/     banner covers, p{n}.jpg
```

Field conventions:

- `id` must match the identifier used by the server; `type` is one of `item`, `currency`, `equipment`, and so on.
- `rare` is a number from **1 to 6**, rendered as stars.
- `material=1` marks a repeatable enhancement material; `0` marks a unique psychube.
- Missing icons fall back to a placeholder and do not affect functionality.

Changes take effect after restarting the application; no rebuild is required.

---

## 7. Troubleshooting

**A port is already in use**
The launch page lists the occupying process name and PID. **Stop all** terminates the processes holding
those ports, including instances not started by this application.

**Login repeatedly returns 401**
enigma rotates the token after every successful login, while the client does not persist it. After a
disconnect, sign in again using the e-mail login method to obtain a new token.

**Mail was sent but does not appear in game**
Mail is synchronised only when the game world is re-entered. Return to the main menu and enter again.
For immediate delivery, use **Direct grant**.

**Save restore fails**
Stop the server first. The application backs up the current save automatically before restoring.

**Banner or configuration changes do not take effect**
Changes to `config.toml` require a server restart.

---

## 8. Building from source

```powershell
# Prerequisites: Node.js 18+, Rust (MSVC toolchain), WebView2
npm install
npm run tauri:build        # runs tsc --noEmit first, then bundles
# output: src-tauri/target/release/enigma-launcher.exe
```

If `NODE_OPTIONS` contains a preload script that writes to standard output, clear it before building,
otherwise the esbuild version probe fails: `cmd /c "set NODE_OPTIONS=&& npm install"`.

Pushing a `v*` tag triggers `.github/workflows/release.yml`, which builds the application and attaches
`EnigmaGMTooL-windows-x64.zip` to the release.

---

## 9. Disclaimer

- This tool is intended for research and personal use on self-hosted servers. Commercial use is prohibited.
- It is not affiliated with or endorsed by the game developer or the enigma upstream project.
- This repository contains no server program and no client patch.
- Names and icons under `data/` are the property of their respective rights holders and are used for
  local catalog display only. If redistribution is restricted in your jurisdiction, delete the image
  files; the application remains functional.
- Any consequences of modifying save data with this tool are the responsibility of the user.
  Use the backup functions in the **Save data** module.

## 10. License

[GPL-3.0](LICENSE)
