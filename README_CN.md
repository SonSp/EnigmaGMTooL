# EnigmaGMTooL

[English](README.md) | 简体中文

面向 **enigma**（《重返未来：1999》服务端实现）的桌面管理工具。

提供服务器进程管理、GM 指令控制台、物品与角色图鉴、资源发放、存档备份及卡池配置等功能，
以减少手工编辑配置文件与数据库的操作成本。

> 本项目为独立工具，与游戏开发方及 enigma 上游项目不存在隶属或授权关系。

---

## 界面预览

| 启动页 | 首次配置引导 |
| :---: | :---: |
| ![启动页](docs/screenshots/launch.png) | ![引导](docs/screenshots/onboarding.png) |

| 物品图鉴 | 角色图鉴 | 心相图鉴 |
| :---: | :---: | :---: |
| ![物品图鉴](docs/screenshots/items.png) | ![角色图鉴](docs/screenshots/characters.png) | ![心相图鉴](docs/screenshots/psychubes.png) |

## 1. 适用范围

本工具不包含服务端本体，需在**已部署完成的 enigma 服务端**环境中使用。

本项目是对 enigma 自带 GM 功能的图形化封装，不修改服务端代码，仅通过其 HTTP 接口、GM 桥接与本地数据库完成操作。

enigma 项目地址：https://github.com/yoncodes/enigma

| 项目 | 要求 |
|---|---|
| 操作系统 | Windows 10 / 11（64 位） |
| 运行时 | WebView2 Runtime（Windows 11 内置；Windows 10 如缺失请另行安装） |
| 服务端 | 已部署的 enigma，目录中应包含 `sdkserver.exe`、`gameserver.exe`、`muipserver.exe`、`config.toml` 与 `data` |
| 客户端 | 已应用补丁的客户端，目录中应包含 `reverse1999.exe` 与 `launcher.exe` |

程序以单文件形式分发，无需安装 .NET、Python 或 Rust 运行时。

---

## 2. 部署与首次配置

1. 从 Releases 页面下载 `EnigmaGMTooL-windows-x64.zip`，解压至具有写入权限的目录。
2. 启动 `EnigmaGMTooL.exe`，首次运行将显示配置引导。
3. 在引导中依次指定服务端目录与客户端目录；程序会自动校验目录内容并读取 `config.toml`。
4. 点击「启动服务端」，等待四个端口状态标识全部转为就绪。
5. 点击「启动游戏」。该操作需要管理员权限，将出现一次 UAC 提示。

配置保存在可执行文件同目录的 `settings.json`，运行日志位于 `logs\`，存档备份位于 `backups\`。

---

## 3. 可选资源包

角色立绘（135 张）与皮肤立绘（269 张）体积较大，未随主程序打包，
以 `assets-art.zip`（约 174 MB）的形式发布于同一 Release 页面。

安装方式：

1. 下载 `assets-art.zip`。
2. 解压至程序的 `data` 目录，文件将补入 `data\chars\`。
3. 重启程序。

未安装时界面对应位置显示占位提示，其余功能不受影响。

---

## 4. 功能概览

| 模块 | 说明 |
|---|---|
| 启动 | 启停服务端进程（含非本程序启动的实例）、启动游戏客户端、查看端口占用、实时查看日志（自动剔除 ANSI 控制符） |
| GM 控制台 | 关卡通关（单关 / 整章 / 全部主线）、按类型发放材料、角色数值编辑、执行任意指令；高危操作需三步确认 |
| 物品图鉴 | 226 项材料与货币，含图标、中英文名称、稀有度及当前持有数量；支持多选批量发放 |
| 角色图鉴 | 143 名角色（含 8 名国际服尚未实装），提供头像、立绘与皮肤，并标注持有状态与塑造立绘 |
| 心相图鉴 | 112 个五星 / 六星心相；「我的心相」支持逐条调整等级、突破、精炼，并可删除多余实例 |
| 我的角色 | 读取账号内角色，修改等级、共鸣与塑造等级 |
| 存档 | 手动备份与恢复（服务端运行期间禁止恢复），发放邮件或批量 GM 前自动备份 |
| 卡池 | 198 个历届卡池，按大版本与小版本分层展示并附官方封面；勾选结果写回 `config.toml` |

界面支持中文 / English 双语及深色 / 浅色两套主题。

---

## 5. 发放通道

| 内容 | 通道 |
|---|---|
| 道具、货币、心相、体力道具 | 游戏内邮件。单封邮件可携带全部内容，在邮箱点击「全部领取」即可。邮件由服务端在**重新进入游戏世界**时下发，因此需退回主界面后再次进入才会显示；如需即时到账，可选择「直接发放」 |
| 角色、服装 | 直接执行 GM 指令 |

所有发放操作均需二次确认，高危操作需三步确认。

---

## 6. 数据目录

`data/` 下均为标准 CSV 文件与图片资源，可直接使用表格软件编辑替换：

```
data/
├─ items.csv        物品与货币  id,type,name_cn,name_en,rare,category,group,icon,note
├─ characters.csv   角色        id,name_cn,name_en,rare,avatar,splash,skins,note
├─ skins.csv        皮肤        id,char_id,char_cn,name_cn,name_en,rare,kind,image,note,gain
├─ psycubes.csv     心相        id,name_cn,name_en,rare,icon,material
├─ stages.csv       主线关卡    id,chapter_id,code,name_cn,name_en
├─ chapters.csv     章节        id,code,name_cn,name_orig
├─ pools.csv        历届卡池    id,cand,pick,pnote,major,version,ptype,name_cn,name_en,start,end,up,cover
├─ icons/           物品图标    {id}.png
├─ psycubes/        心相图标    {id}.png
├─ chars/           角色头像    {id}.png（立绘与皮肤见 assets-art.zip）
└─ pool_covers/     卡池封面    p{n}.jpg
```

字段约定：

- `id` 必须为服务端实际使用的编号，`type` 取值为 `item`、`currency`、`equipment` 等。
- `rare` 以 **1~6** 的数字表示，界面渲染为星级。
- `material=1` 表示可重复获取的增幅素材，`0` 表示唯一心相。
- 图标缺失时显示占位符，不影响功能。

修改后重启程序即可生效，无需重新编译。

---

## 7. 常见问题

**端口被占用**
启动页会列出占用端口的进程名称与 PID。「全部停止」可终止占用这些端口的进程，包括并非由本程序启动的实例。

**登录持续返回 401**
enigma 在每次登录成功后轮换 token，而客户端不会持久保存。掉线后请改用邮箱登录方式重新获取 token。

**邮件已发放但游戏内未收到**
邮件仅在重新进入游戏世界时同步，退回主界面后再次进入即可。如需即时到账请使用「直接发放」。

**存档恢复失败**
需先停止服务端。恢复前程序会自动备份当前存档。

**卡池或配置修改未生效**
`config.toml` 的改动需重启服务端后生效。

---

## 8. 从源码构建

```powershell
# 前置：Node.js 18+、Rust（MSVC 工具链）、WebView2
npm install
npm run tauri:build        # 先执行 tsc --noEmit 类型检查，随后打包
# 产物：src-tauri/target/release/enigma-launcher.exe
```

若环境变量 `NODE_OPTIONS` 含有向标准输出打印内容的预加载脚本，构建前需清空，
否则 esbuild 的版本探测会失败：`cmd /c "set NODE_OPTIONS=&& npm install"`。

推送 `v*` 形式的标签将触发 `.github/workflows/release.yml`，自动完成构建并将
`EnigmaGMTooL-windows-x64.zip` 附加至 Release。

---

## 9. 免责声明

- 本工具仅限个人自建服务器的研究与使用，禁止用于商业用途。
- 与游戏开发方及 enigma 上游项目不存在隶属或授权关系。
- 本仓库不包含服务端程序本体，亦不包含任何客户端补丁。
- `data/` 中的名称与图标版权归原权利人所有，仅用于本地图鉴展示。若所在地区对二次分发有更严格限制，
  可删除相应图片文件，程序仍可正常运行。
- 使用本工具修改存档所产生的一切后果由使用者自行承担，建议配合「存档」模块的备份功能使用。

## 10. 许可

[GPL-3.0](LICENSE)
