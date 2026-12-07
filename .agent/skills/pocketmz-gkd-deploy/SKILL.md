---
name: pocketmz-gkd-deploy
description: Deploy, update, and verify the GKD Mini Plus (ROCKNIX, 192.168.31.82) edition of PocketMZ, including beta-runtime.sqfs atomic replacement, full host scripts/patches sync, .handheld-hotkeys F2 combos, and EmulationStation .rpgmz end-to-end verification. Use when working on GKD 192.168.31.82 deployment or GKD-specific ES/F2 hotkey regression.
---

# PocketMZ GKD Mini Plus (ROCKNIX) 专用版部署与回归规范

## 1. GKD 专用特性锁定清单（防切版丢特性）
- **目标主机**：GameKiddy GKD Mini Plus（ROCKNIX，`192.168.31.82`，屏幕 `640x480`，`POCKETMZ_DATA=/storage/pocketmz`）。
- **专有入口**：`/usr/bin/pocketmz` CLI + EmulationStation `/storage/.config/emulationstation/es_systems.cfg`（`rpgmz` 系统直启 `/storage/roms/rpgmz/*.rpgmz`，命令 `/usr/bin/pocketmz run %ROM%`）。**部署时严禁破坏 `/usr/bin/pocketmz` 与 `es_systems.cfg`**。
- **专有热键标志**：必须确认 `/storage/pocketmz/.handheld-hotkeys` 存在（触发 `POCKETMZ_HANDHELD_HOTKEYS=1` 并由 `pocketmz-run.sh` 在 Beta 与 NW.js 分支统一拉起 `pocketmz-hotkeys.py`）。完整 GKD F2 热键表：
  - `F2 + F1`：打开/关闭游戏内菜单（`PocketMZ_Menu.js`）
  - `F2 + Start`：退出游戏（无 9334 连接或 3 秒连按两次强杀 `MainThread`/`node`/`nw` 保底）
  - `F2 + Select`：回到标题画面
  - `F2 + B`：切换虚拟鼠标模式（替代 Port 版 `Select+L1`，零冲突）
  - `F2 + A`：暂停 / 继续游戏
  - `F2 + L1` / `F2 + R1`：慢动作开关 / 按住快进
  - `F2 + L3` / `F2 + R3`：打开存档页 / 打开读档页
  - `F2 + X`：`grim` 截图（保存至 `/storage/roms/screenshots`）
  - `F2 + Y`：切换 FPS 显示
  - `F2 + ↑` / `↓`：音量 `+10%` / `-10%`
  - **系统级兜底**：ROCKNIX 系统级 `Start + Select + L1` 强杀。
- **专有行为红线**：
  - `pocketmz-audio-quirk.sh` 在 GKD 上必须**严格不命中**（退出码 `0`、0 后台守护进程）；
  - `pocketmz-pad.py` 保留 ROCKNIX `es_input.cfg` 映射；
  - `640x480` 下 `displayMode=integer` 必须自动回退为 `fit`。

## 2. 分级硬超时与防卡死红线（强制模板）
- **SSH/SCP 固定参数**：`-o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=3`
- **分级 `timeout` 矩阵**：
  | 操作类型 | 超时上限 | 规范 |
  |---|---|---|
  | SSH 只读探针 / MD5 / 进程检查 | `timeout -k 5 20` | 禁止无上限全盘扫描 |
  | 本地门禁 / `ci-fast.js` / 单测 | `60s` | `node tests/ci-fast.js` |
  | GKD 真入口烟测（ES 命令） | `timeout -k 5 45` ~ `60` | 进 `Scene_Title` 后主动 `SIGTERM`，`5s` 后 `SIGKILL` |
  | 远端后台守护进程启动 | 立即返回 | 必须附加 `</dev/null >/tmp/<log> 2>&1 &` |
  | `scp` 传输 `beta-runtime.sqfs` | `180s` | 传完必须校验 SHA256 |
  | 重打 squashfs 镜像 | `timeout -k 10 480` | 仅在无运行游戏时执行 |
- 任意命令触发退出码 `124` 立即记录超时点并中断/跳过，严禁死等。

## 3. 镜像替换与全量同步红线（防同名错位与跨版本撕裂）
- **镜像目标路径强制为 `/storage/pocketmz/beta-runtime.sqfs`**：
  1. 先确认无运行中的 `pocketmz-` / `pmzrun` / `nw` / `pocketmz-hotkeys` 进程；
  2. 卸载 `/storage/pocketmz/beta/rt` 与 `/storage/pocketmz/beta/rt-img`（若已挂载）；
  3. 上传新版独立镜像后原子替换 `/storage/pocketmz/beta-runtime.sqfs` 并校验 SHA256；**严禁遗留 `beta-runtime-standalone.sqfs` 造成版本错位**。
- **一次性成套同步全部 17 个宿主机文件**（全部校验两端 MD5 与 HEAD 100% 一致）：
  - `/storage/pocketmz/`（11 个）：`pocketmz-env.sh`、`pocketmz-run.sh`、`pocketmz-chroot.sh`、`pocketmz-audio-quirk.sh`、`pocketmz-launcher.py`、`pocketmz-library.py`、`pocketmz-pad.py`、`pocketmz-hotkeys.py`、`pocketmz-maint.sh`、`pocketmz-uninstall.sh`、`pocketmz-menu.sh`
  - `/storage/pocketmz/beta/`（2 个）：`run-pmzrun.sh`、`beta-mount.sh`
  - `/storage/pocketmz/patches/`（4 个）：`PocketMZ_Menu.js`、`PocketMZ_PluginFixes.js`、`PocketMZ_Handheld.js`、`PocketMZ_HandheldMV.js`
- 同步核查 `/storage/pocketmz/beta/` 下若存在 `pmzrun.js`、`overlay.js`、`pmzrt/*.js` 裸文件，必须同步至最新 HEAD（否则 `beta/run-pmzrun.sh` 会将其只读 bind-mount 覆盖内置镜像）。
- 清理历史崩溃残留的 `games/<id>/beta-status.json` 时，**严禁触碰任何 `save/` 目录或游戏本体**。

## 4. GKD 真入口回归门禁（落实规则 3）
必须执行 ES 真实入口命令：`/usr/bin/pocketmz run "/storage/roms/rpgmz/<测试游戏>.rpgmz"`（带 `45s` 硬超时，进标题后安全停止），并逐项核验：
1. 运行期 `ps` 确认 `pocketmz-hotkeys.py` 存活、`/tmp/pmz-hotkeys.log` 监听 `127.0.0.1:9334`、`run.log` 出现 `quit with F2+Start`、正常到达 `Scene_Title`、0 JS 异常、0 GL 错误；
2. `/storage/pocketmz/pocketmz-launcher.py --selftest` 通过且 `grep "画面显示"` 命中 `PocketMZ_Menu.js` 与 `pocketmz-launcher.py`；
3. `pocketmz-library.py` 确认 ES `.rpgmz` 同步正常、零重复、游戏 ID 与存档零漂移；
4. `pocketmz-audio-quirk.sh` 反向白名单严格不触发（退出码 `0`、0 守护进程）；
5. 退出后 `ORPHANS=0`（含 `pocketmz-hotkeys.py` 干净退出无残留）。
