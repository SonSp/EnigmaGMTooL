# EnigmaGMTooL

[English](README.md) | [简体中文](README_CN.md)

**enigma**（《重返未来：1999》私服端）的图形化管理工具。

一键启停服务端、GM 操作台、物品 / 角色 / 心相图鉴、资源批量发放、存档备份、卡池管理。

> 仅供**你自己搭建的服务端**使用，与游戏厂商及 enigma 上游项目无隶属关系。

---

## 系统要求

| | |
|---|---|
| 系统 | Windows 10 / 11（64 位） |
| WebView2 | Win11 自带；Win10 若缺失请安装 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) |
| 服务端 | 已部署好的 enigma（含 `sdkserver.exe`、`gameserver.exe`、`muipserver.exe`、`config.toml`、`data`） |

无需安装 .NET / Python / Rust 运行时——**单文件 exe，解压即用**。

---

## 快速开始

1. 从 [Releases](../../releases) 下载 `EnigmaGMTooL-windows-x64.zip`，解压到任意可写目录
2. 运行 `EnigmaGMTooL.exe`
3. 首次启动会弹出引导：
   - 选**服务端目录**（含 `gameserver.exe`、`config.toml`、`data` 的那个文件夹）
   - 选**客户端目录**（含 `reverse1999.exe` 与补丁 `launcher.exe`）
4. 点「启动服务端」，等四个端口指示灯全绿
5. 点「启动游戏」（会弹一次 UAC，补丁需要管理员权限）

配置写入 exe 同目录的 `settings.json`，日志在 `logs\`，存档备份在 `backups\`。

---

## 可选美术包（立绘 / 皮肤）

角色**全身立绘**（135 张）和**皮肤立绘**（269 张）不打进主下载包，放在 Release 的
`assets-art.zip`（约 174 MB）。

1. 在同一个 Release 页面下载 `assets-art.zip`
2. **解压到 `data` 目录**——它会把文件补进 `data\chars\`
3. 重启启动器

不装也不影响任何功能，界面会显示「无立绘 / 无图」。

---

## 功能

| 页面 | 作用 |
|---|---|
| **启动** | 启停全部服务端进程（含外部启动的）、启动游戏、查看端口占用、实时日志（已剥离 ANSI 颜色码） |
| **GM 操作台** | 通关关卡（单关 / 整章 / 全部主线）、按类型发放材料、角色数值编辑、自由命令；高危操作需三步确认 |
| **物品图鉴** | 226 件材料与货币，含图标、中英文名、星级和**当前持有数量**；支持多选批量发放 |
| **角色图鉴** | 143 名角色（含 8 名国际服未上线），头像 + 立绘 + 皮肤；标注已拥有与塑造立绘 |
| **心相图鉴** | 112 个 5★/6★ 心相；「我的心相」可逐条改等级 / 突破 / 精炼，也可删除多余实例 |
| **我的角色** | 读取账号内角色，直接改等级、共鸣、塑造 |
| **存档** | 手动备份、恢复（服务端运行时拒绝）、发信 / 批量 GM 前自动备份 |
| **卡池** | 198 个历届卡池，按大版本 → 小版本分层，带官方封面；勾选后写回 `config.toml` |

界面支持**中文 / English** 与**深色 / 浅色**主题。

---

## 发放是怎么送达的

| 内容 | 通道 |
|---|---|
| 道具 / 货币 / 心相 / 体力 | **游戏邮件**——一封邮件装全部，到邮箱点「全部领取」。邮件要**退出到游戏主界面、再进一次**才会刷新出来；想立刻到账就选「直接发放」 |
| 角色 / 服装 | GM 直发 |

所有发放都有二次确认，高危操作需要三次。

---

## 数据目录

`data/` 下全是普通 CSV 加图片，可以用 Excel 打开、随时替换：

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
├─ chars/           角色头像    {id}.png（立绘与皮肤在 assets-art.zip 里）
└─ pool_covers/     卡池封面    p{n}.jpg
```

- `id` 必须是服务端真实 id，`type` 为 `item` / `currency` / `equipment` 等
- `rare` 用 **1~6 数字**（界面显示为星星）
- `material=1` 表示增幅素材（可重复获取），`0` 表示唯一心相
- 缺图标时显示占位，不影响功能

改完 CSV **重启启动器**即可生效，不需要重新编译。

---

## 常见问题

**端口被占用？**
启动页会显示占用端口的进程名与 PID。点「全部停止」可以结束占用这些端口的进程——**包括不是本工具启动的**。

**登录老是 401？**
enigma 每次登录成功都会轮换 token，而客户端不会保存。掉线后用「邮箱登录」重新取一次 token 即可。

**邮件发了但游戏里没有？**
邮件只会在重新进入游戏世界时拉取——**退出到主界面，再进一次**就能看到。想立刻到账请用「直接发放」。

**恢复存档失败？**
必须先把服务端停掉。恢复前工具会自动把当前存档再备份一份。

**改完卡池 / 配置没生效？**
`config.toml` 的改动需要**重启服务端**。

---

## 从源码构建

```powershell
# 前置：Node.js 18+、Rust（MSVC 工具链）、WebView2
npm install
npm run tauri:build        # 会先跑 tsc --noEmit 类型检查，再打包
# 产物：src-tauri/target/release/enigma-launcher.exe
```

> 若环境变量 `NODE_OPTIONS` 里带了会向 stdout 打印横幅的预加载脚本，需先清空：
> `cmd /c "set NODE_OPTIONS=&& npm install"`，否则 esbuild 版本探测会失败。

推送 `v*` 标签会触发 `.github/workflows/release.yml`，自动构建并把
`EnigmaGMTooL-windows-x64.zip` 挂到 Release 上。

---

## 免责声明

- 仅供**个人自建服务器**的研究与使用，**禁止商业用途**。
- 与游戏厂商（Bluepoch）及 enigma 上游项目**无任何隶属或授权关系**。
- 本仓库**不包含服务端本体**，也不包含任何破解补丁。
- `data/` 中的名称与图标版权归原厂所有，仅作本地图鉴展示。若你所在地区对二次分发有更严格的限制，
  请删除对应图片文件后使用，程序仍可正常运行。
- 使用本工具修改存档造成的任何后果由使用者自行承担，请善用「存档」页的备份功能。

## 许可

[GPL-3.0](LICENSE)
