# PocketMZ

在 64 位 Linux（`aarch64`）掌机上运行 **RPG Maker MV / MZ** 游戏的轻量运行时与双屏/单屏启动器。已实机验证：

- **Anbernic RG DS Plus（BananaOS）**：原生双屏支持（上屏游戏 / 下屏触控板、快捷栏与游戏内菜单，以及双屏 SDL2 启动器）。
- **GKD Mini Plus（ROCKNIX）** 及其他 **PortMaster** 单屏 Linux 掌机（已为 ArkOS / muOS / KNULLI 等补充路径、音频与驱动回退适配）。

游戏本体不包含在本仓库中，原游戏文件夹全程**只读、不被修改**。项目采用 GPL-3.0 开源协议，与 KADOKAWA / Gotcha Gotcha Games 无关。

> 声明：本项目代码由 AI 编写，由维护者提出需求并完成真机实测与取舍；按现状提供、不做担保，请妥善备份重要存档。

---

## 一、安装与游戏放置

### 1. 安装方式

- **BananaOS（RG DS Plus）国区商店 / 手动 Port 二合一包（`PocketMZ-BananaOS-DS-v*.zip`，当前 `v2026.12.25.1`）**：
  - **国区商店安装（推荐）**：在商店应用列表搜索安装 **PocketMZ**，后续更新直接覆盖升级并自动保留用户数据。
  - **Windows 直接解压手动安装**：直接解压 `PocketMZ-BananaOS-DS-v2026.12.25.1.zip`，将 `PocketMZ.sh` 与 `PocketMZ/` 拷贝到 **TF1 `/data/roms/ports/`** 或 **TF2 `/run/sd2/roms/ports/`** 即可运行（内置权限自愈与显式解释器调用，无需 SSH 补权限）。
    1. 解压后让 `PocketMZ.sh` 和 `PocketMZ/` 直接位于 `ports/` 顶层，不要多套一层外层目录；
    2. 勿用 Windows 记事本编辑 `.sh` 文件，以防换行符变为 CRLF。
- **PortMaster 单屏版（ROCKNIX 等）**：下载 `PocketMZ-beta-only-v*.tar.gz`（约 82 MB，支持开源 `panfrost` 与闭源 `libmali` / PowerVR）或 `PocketMZ-full-v*.tar.gz`（含 NW.js 回退，需 `panfrost`），解压后将 `PocketMZ.sh` 与 `PocketMZ/` 放到 `roms/ports/` 根目录。

### 2. 游戏目录位置

| 内容 | 路径（BananaOS） | 路径（ROCKNIX / PortMaster） | 说明 |
| --- | --- | --- | --- |
| 游戏本体 | `/run/sd2/roms/rpgmaker/`（优先）或 `/data/roms/rpgmaker/` | `/storage/roms/rpgmaker/` | 支持子文件夹分类（最多 4 层） |
| 存档目录 | `roms/savestates/rpgmz/<游戏目录名>/save/` | `/storage/roms/savestates/rpgmz/<游戏目录名>/save/` | 与电脑端通用，原游戏目录只读 |
| 自动备份 | `roms/savestates/rpgmz/<游戏目录名>/save-backups/` | 同上 | 每次启动前有变动自动滚动保留快照 |
| 自定义封面 | `PocketMZ/data/launcher/library/covers/<id>.custom.png` | 同上 | 优先级最高，清理缓存时永不删除 |
| 实机截图 | `/run/sd2/roms/screenshots/` | `/storage/roms/screenshots/` | 启动器与系统级截图输出目录 |

### 3. 哪些游戏可直接运行 / 需要先转换

- **可直接运行**：
  - **RPG Maker MZ**：目录内直接包含 `index.html` 与 `js/rmmz_core.js`。
  - **RPG Maker MV**：目录内包含 `package.json`、`www/index.html` 与 `www/js/rpg_core.js`。
- **需先用 PC 端转换器处理**（见下文第五节）：
  - **单文件/半封包 `Game.exe`**（Enigma Virtual Box，缺少完整的 `js/` / `data/`，启动器会标注「需要转换」）。
  - **需离线解密资源**（`.rpgmvp` / `.png_` 等）。
  - **Linux 大小写路径不一致**导致贴图/音频找不到。
  - **高码率过场视频**（可顺便转码为 480p / 720p）。

> 首次启动单个游戏会建立精简副本、裁剪大字体并缓存超大图/APNG，黑屏或加载几十秒到 1～3 分钟属正常现象；第二次及之后启动只需数秒。

---

## 二、启动器操作与热键速查

### 1. DS 双屏启动器（`pocketmz-launcher-ds.py`）

| 按键 / 操作 | 功能 | 备注 |
| --- | --- | --- |
| `↑` / `↓` | 切换选中游戏 | 在设置页中移动光标 |
| `A` | 启动当前游戏 | 在设置页中确认/切换 |
| `B` | 退出启动器 | 后台刮削中先取消刮削；子菜单中返回上一级 |
| **`X`** | **单游戏参数 / 设置（`gset`）** | 收藏、状态标签、刮削、缩放、平滑、运行时、重置 |
| **`Y`** | **切换当前游戏收藏** | 标题左侧显示暖金竖条与「收藏」徽章 |
| `L1` / `R1` | 切换筛选分类标签 | 全部 / 收藏 / 在玩 / 通关 / MV / MZ |
| `L2` / `R2` | 切换上屏预览图（上一张 / 下一张） | 支持标题图、DLsite 样图与本地截图轮播 |
| **`Select`（松手）** | **切换排序方式** | 按住期间触发其他组合键时不生效，避免冲突 |
| `Start` | 打开全局设置 | 语言、默认缩放/滤镜、批量刮削、导出存档、卸载 |
| **`Select + R1`** | **启动器内置抓屏（PNG）** | 保存至 `/run/sd2/roms/screenshots/`，键盘 **`F12`** 同效 |
| **`Select + Start`** | 退出启动器 | 返回系统主界面 |
| 下屏触控 | 滑动列表 / 单击选中 / 双击启动 | 支持点击顶部标签栏、排序按钮与底部功能栏 |

#### 双屏运行期专属特性（RG DS Plus / BananaOS）

- **模式 A（默认）**：上屏运行游戏，下屏为相对触控板（`滑动仅移光标 | 轻点 = 左键 | 双击按住 = 拖拽 | 双指轻点 = 右键`），底部 5 键快捷栏为 `菜单` / `游戏菜单` / `切下屏` / `加速: 1x` / `息屏`。
- **模式 B / D1 / D2**：支持通过 `切下屏` / `游戏菜单` 将游戏菜单与副屏画面切至下屏。
- **模式 C（息屏）**：点击 `息屏` 关闭下屏显示，点触唤醒回模式 A。
- **双屏金手指同显（`dsLiveSplit`）**：开启 `showCheats` 后可单独开启 `dsQuickBar`（下屏快捷栏）与 `dsLiveSplit`（上屏继续游戏，下屏常驻金手指/编辑器面板，支持焦点切换）。
- **触摸防重与灵敏度**：启用 `SDL_TOUCH_MOUSE_EVENTS=0` 避免触摸转鼠标重复事件，支持逐游戏 `touchSensitivity` 触控板灵敏度。

### 2. 单屏启动器（`pocketmz-launcher.py`）

| 按键 | 功能 | 与 DS 版差异 |
| --- | --- | --- |
| `A` / `B` | 启动 / 返回退出 | — |
| **`X`** | **切换收藏** | 注意：单屏版 `X` 为收藏，`Y` 为单游戏菜单 |
| **`Y`** | **单游戏参数 / 删除游戏** | 可重置单游戏设置、保留存档或删除游戏 |
| `L1` / `R1` | 切换分类标签 | — |
| `L2` / `R2` | 切换预览图上一张 / 下一张 | — |
| `Select`（松手） | 切换排序方式 | 按住期间按了组合键则不触发 |
| `Start` | 打开全局设置 | 语言切换：`Start` → `Language`（实时生效） |
| `Select + Start` | 退出启动器 | — |

---

## 三、游戏内操作与功能热键速查

### 1. 通用组合键（Beta / NW.js 通用）

| 组合键 | 功能 | 说明 |
| --- | --- | --- |
| **`Select + X`** | **打开 / 关闭 PocketMZ 菜单** | 自动暂停游戏并拦截手柄输入，不透传给游戏 |
| **`Select + Start`** | **安全退出游戏** | 等待异步存档写盘完成后返回启动器 |
| **`Select + Y`** | 返回游戏标题画面 | — |
| **`Select + L1`** | 开关虚拟鼠标模式 | 适合无右摇杆掌机（方向键/左摇杆移光标、`A` 左键、`B` 右键） |

### 2. 默认游戏按键与对话辅助

| 按键 | 默认功能 | 说明 |
| --- | --- | --- |
| `A` / `B` / `Start` | 确定（`Enter`） / 取消与菜单（`Esc`） | — |
| `Y` / `Select` | 冲刺（`Shift`） | — |
| `L1` / `R1` | 上一页 / 下一页（`PageUp` / `PageDown`） | — |
| **`R2`** | **开关对话快进（`skipToggleKey`）** | 边沿触发开关；默认遇到选项框自动停下（`skipStopOnChoice`） |
| **`L2`** | **开关对话自动播放（`autoToggleKey`）** | 默认基准间隔 `1500ms`，开启按字数动态延迟 |
| 十字键 / 左摇杆 | 方向移动（虚拟鼠标模式下移动光标） | 摇杆死区默认 `0.25`（可选 `0.15 / 0.25 / 0.35`） |
| 右摇杆 / `L3` / `R3` | 虚拟鼠标指针 / 右键 / 左键 | 可在按键设置中调整速度或关闭 |

> `R2` / `L2` 对话开关可在 `Select + X` 菜单内重设或设为 `off`。

### 3. 游戏内菜单核心功能（`Select + X`）

- **画面与性能**：渲染缩放（`screen` / `native` / `0.75`）、显示模式（`fit` / `cover` / `integer`）、平滑缩放、滤镜（`off` / `sharp` / `lcd` / `crt` / `cas`）、帧率上限（30 / 60）、显示 FPS、总音量。
- **按键与灵敏度**：支持 12 个单键逐游戏重映射、摇杆死区、光标速度与 DS 触控板灵敏度。**子页第 1 条固定为「恢复默认按键与灵敏度」**，防止误改键锁死；`Select + X` 与 `Select + Start` 系统保留键受保护不可覆盖。
- **双卡存档快照**：支持在游戏内查看/手动创建/恢复 `save-backups/` 快照，多卡设备（如 TF1 `/data` + TF2 `/run/sd2`）支持切换目标备份卷（异卡防单卡损坏）。
- **金手指 / 调试（默认隐藏）**：`showCheats` 默认为 `false`，在菜单设置中开启后显示（含倍速、无敌、穿墙、资源/变量/开关/道具/角色编辑与数字输入面板）；DS 双屏可另开 `dsQuickBar`（Mode A 下屏 5 按钮快捷栏）与 `dsLiveSplit`（双屏同显金手指）。

### 4. 系统级 `F2` 热键守护（`pocketmz-hotkeys.py`）

仅在带物理 `F2` 键的 `retrogame_joypad` 掌机启用（监听 `127.0.0.1:9334`）：

| 组合键 | 功能 |
| --- | --- |
| `F2 + F1` | 打开 / 关闭 PocketMZ 菜单 |
| `F2 + Start` | 软退出（无 9334 连接或 3 秒内连按两次则强制终止 `SIGTERM` → `SIGKILL`） |
| `F2 + Select` | 返回游戏标题画面 |
| `F2 + L3` / `F2 + R3` | 快捷存档 / 快捷读档 |
| `F2 + L1` / `F2 + R1`（按住） | 减速 / 加速 |
| `F2 + A` / `F2 + B` | 暂停 / 切换虚拟鼠标 |
| `F2 + X` | 系统截图（`grim` 保存至 `/storage/roms/screenshots/`） |
| `F2 + Y` / `F2 + ↑ / ↓` | 切换 FPS 显示 / 音量调节 |

---

## 四、进阶用法与常见排障

### 1. 画面缩放模式（`renderScale`）

| 模式 | 行为 | 适用场景 |
| --- | --- | --- |
| `screen`（默认） | 按物理屏尺寸直绘，无额外离屏 Pass | 通用默认；`shader=off` 时零额外开销 |
| `native` | 以游戏逻辑分辨率（如 `816x624`）1:1 离屏渲染后硬件放大 | 推荐高分屏（如 RG DS Plus `1024x768`），锐利且省 GPU |
| `0.75` | 以 75% 逻辑分辨率离屏渲染后放大 | 极重特效/低性能场景兜底提帧 |

### 2. 插件兼容问题排查

- **切换核心**：若个别游戏依赖浏览器 DOM 或特殊 `.gif`，在单游戏设置或游戏内菜单将运行时从 `auto`（默认 β）切到 `NW.js`（需 `panfrost` 驱动）。
- **禁用单个内置补丁**：在单游戏 `PocketMZ/data/games/<id>/game/pocketmz.json` 中写入：
  ```json
  {
    "pluginFixes": {
      "disable": ["<fix-id>"],
      "enable": []
    }
  }
  ```

### 3. 商店更新自动保留的用户数据

BananaOS 国区商店覆盖更新时，以下路径在 `package.keep` 中受到保护，不会被清空：

- `PocketMZ/data/settings.json`（全局设置）
- `PocketMZ/data/games`（单游戏精简副本、`pocketmz.json` 覆写与状态）
- `PocketMZ/data/launcher/library`（`state.json`、`library-meta.json`、`library-scrape.json`、`covers/` 等收藏、时长、状态标签与已刮削封面）
- 独立于应用目录的 `roms/rpgmaker/`（游戏本体）与 `roms/savestates/rpgmz/`（存档与快照）全程不受影响。

---

## 五、PC 端工具（转换器与批量刮削）

### 1. 离线预处理与转换器（`tools/pocketmz-convert.py`）

Windows 可直接双击 `tools/PocketMZ转换器.bat` 使用图形界面；命令行示例：

```bash
# 解包 Game.exe + 默认开启离线解密与 Linux 大小写修复 + 生成体检清单
python tools/pocketmz-convert.py "D:\Games\MyGame" --out "D:\Converted"

# 顺便将高于 480p 的视频转码为 480p（可选 720）
python tools/pocketmz-convert.py "D:\Games\MyGame" --out "D:\Converted" --video --video-height 480

# 安全降采样白名单内超大图（默认关闭，最大边长 2048）
python tools/pocketmz-convert.py "D:\Games\MyGame" --out "D:\Converted" --downscale-images --max-img-dim 2048

# 转换后通过局域网 tar-over-SSH 直推掌机（支持 --dry-run 预览）
python tools/pocketmz-convert.py "D:\Games\MyGame" --out "D:\Converted" --push-to 192.168.31.23

# 局域网免拔卡直传子命令（也可在 GUI「局域网直传」标签页操作）
python tools/pocketmz-convert.py probe --host 192.168.31.23 --key "C:\Users\storm\.ssh\gkd_ed25519"
python tools/pocketmz-convert.py push-game --host 192.168.31.23 --src "D:\Converted\MyGame" --conflict abort
python tools/pocketmz-convert.py list-saves --host 192.168.31.23
python tools/pocketmz-convert.py pull-save --host 192.168.31.23 --game-id "MyGame" --out "D:\SaveBackups"
python tools/pocketmz-convert.py push-save --host 192.168.31.23 --game-id "MyGame" --src "D:\SaveBackups\MyGame\...\save" --volume sd2
```

> 局域网直传使用 Python 标准库 `tarfile` + 系统 `ssh` 流式传输，兼容 BananaOS TF2/TF1 `exFAT` 与 ROCKNIX，推游戏前自动校验容量/运行态并原子落位，回推存档前强制在掌机创建 `pre-push` 备份快照。

### 2. 批量封面与实机样图刮削（`tools/scrape-library.py`）

支持识别 `RJ` / `VJ` / `BJ` 编号（6～8 位），离线无网时自动回退至 `System.json` 主标题底图：

```bash
# 仅预览待刮削编号（不联网、不写盘）
python tools/scrape-library.py --ssh root@192.168.31.23 --key "C:\Users\storm\.ssh\gkd_ed25519" --dry-run

# 远程批量刮削并同步到 BananaOS
python tools/scrape-library.py --ssh root@192.168.31.23 --key "C:\Users\storm\.ssh\gkd_ed25519" --data /data/roms/ports/PocketMZ/data

# 本地库刮削 / 清理孤儿缓存（永不删除 .custom.*）
python tools/scrape-library.py --local "D:\path\to\launcher\library" --prune
```

---

## 六、目录结构与文档

| 路径 | 内容 |
| --- | --- |
| `patches/` | 运行时插件 `PocketMZ_*.js`（渲染优化、内存管控、模块化补丁注册表、游戏内菜单） |
| `scripts/` | 双屏/单屏启动器、PortMaster 入口、`pocketmz-run.sh`、热键守护与维护脚本 |
| `beta/` | 默认无浏览器轻量运行时（Node + 原生扩展 `pmzrt/`） |
| `tools/` | PC 端转换器、批量刮削、性能回归与打包脚本 |
| `BUILD.md` / `PORTING.md` | 从零构建与新机型移植指南 |
| `LICENSE` / `THIRD_PARTY_LICENSES.md` | GNU GPL v3.0（`GPL-3.0-only`）与第三方组件声明 |

---

## English Summary

PocketMZ runs **RPG Maker MV and MZ** games on 64-bit `aarch64` Linux handhelds — hardware-tested on **Anbernic RG DS Plus (BananaOS, native dual-screen)** and **GKD Mini Plus (ROCKNIX / PortMaster)**. Original game folders are always read-only; saves live under `roms/savestates/rpgmz/<game-folder>/save/` with rolling snapshots in `save-backups/`.

- **Install**: BananaOS China Edition Store (recommended), or extract `PocketMZ.sh` + `PocketMZ/` into `roms/ports/`. Put MV/MZ folders in `/run/sd2/roms/rpgmaker/` (or `/data/roms/rpgmaker/` on TF1, `/storage/roms/rpgmaker/` on ROCKNIX).
- **DS Launcher (`pocketmz-launcher-ds.py`)**: `A` launch · `B` exit · `X` per-game settings · `Y` favorite · `L1/R1` filter tabs · `L2/R2` preview carousel · `Select` (release) sort · `Start` global settings · `Select + R1` (or `F12`) screenshot · `Select + Start` quit.
- **Single-Screen Launcher (`pocketmz-launcher.py`)**: `X` favorite · `Y` per-game menu / delete (other keys match DS).
- **In-Game**: `Select + X` PocketMZ menu · `Select + Start` safe quit · `Select + Y` title · `Select + L1` virtual mouse · `R2` skip toggle · `L2` auto-play toggle.
- **PC Tools**: `tools/pocketmz-convert.py` (Enigma unpack, decrypt, Linux case fix, optional video/image downscale) and `tools/scrape-library.py` (batch RJ/VJ/BJ cover & sample scraper).
- **License**: GNU GPL v3.0 (`GPL-3.0-only`). Code is AI-written and hardware-tested by the maintainer; no games included.
