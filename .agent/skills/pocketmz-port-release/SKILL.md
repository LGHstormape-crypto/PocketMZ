---
name: pocketmz-port-release
description: Build, validate, deploy, and release the universal PortMaster edition of PocketMZ (scripts/ports/PocketMZ.sh, standalone beta-runtime.sqfs, Select combos, and cross-CFW targets such as RG DS Plus / muOS / ArkOS / ROCKNIX PortMaster). Use when packaging Port release tarballs, rebuilding standalone beta-runtime.sqfs, deploying to PortMaster handhelds, or running out-of-the-box Port acceptance tests.
---

# PocketMZ 对外通用 Port 版打板与部署规范

## 1. 适用范围与版本特性红线
- **入口**：`scripts/ports/PocketMZ.sh` -> `<ports>/PocketMZ.sh` + `<ports>/PocketMZ/{pocketmz.tar,VERSION}`。优先探测宿主系统固有 `controlfolder`（如 `/opt/system/Tools/PortMaster/control.txt`、`/mnt/mmc/MUOS/PortMaster/control.txt`、`/storage/roms/ports/PortMaster/control.txt` 等），优先于可移动副卡副本。
- **热键基线**：默认 `POCKETMZ_HANDHELD_HOTKEYS=0`（**严禁**在目标机创建 `.handheld-hotkeys` 或同步 `pocketmz-hotkeys.py`）。全程使用通用 `Select` 组合键：
  - `Select + X`：打开/关闭游戏内菜单（`PocketMZ_Menu.js`）
  - `Select + Start`：退出游戏
  - `Select + Y`：回到标题画面
  - `Select + L1`：切换虚拟鼠标模式（无右摇杆/单摇杆机型 D-Pad + 左摇杆控制光标，A 左键、B 右键）
- **兼容基线**：五大 CFW 路径探测（`pocketmz-env.sh`）、纯 ALSA 回退（镜像内须带 `/usr/share/alsa`）、FAT32 UTF-8 存档零漂移、禁止硬编码特定机型路径。

## 2. 分级硬超时与防卡死红线（强制模板）
- **SSH/SCP 固定参数**：`-o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=3`
- **分级 `timeout` 矩阵**：
  | 操作类型 | 超时上限 | 规范 |
  |---|---|---|
  | SSH 只读探针 / MD5 / 进程检查 | `timeout -k 5 20` | 禁止 `find /storage/roms` 等全盘扫描 |
  | 本地门禁 / `ci-fast.js` / 单测 | `60s` | 见第 3 节门禁命令 |
  | 真机单游戏 / 真入口烟测 | `timeout -k 5 45` ~ `60` | 进标题后主动 `SIGTERM`，`5s` 后 `SIGKILL` |
  | 远端后台守护进程启动 | 立即返回 | 必须附加 `</dev/null >/tmp/<log> 2>&1 &` |
  | `scp` 传输大镜像（`*.sqfs` / `.tar.gz`） | `180s` | 传完必须校验 SHA256 |
  | 重打 squashfs 镜像 | `timeout -k 10 480` | 仅在无运行游戏时执行 |
- 任意命令返回退出码 `124` 时，立即记录超时点并中断/跳过，严禁无超时死等。

## 3. 镜像构建与单层独立门禁（防漏打文件）
- **构建命令**：
  - `beta/beta-image.sh --standalone`（压缩参数 `-comp gzip -b 131072`，兼容旧内核如 `<4.14`）；
  - 打 Port 包：`scripts/pocketmz-bundle.sh --beta-only <out_dir>`（β 单核心版，要求 `beta-runtime-standalone.sqfs`）或 `scripts/pocketmz-bundle.sh <out_dir>`（双核心版，含 `rootfs.sqfs` + `beta-runtime.sqfs`）。
- **本地门禁**：
  - `node tools/build-modules.js --check`
  - `sh -n` / `bash -n`（全 `.sh`）与 `python3 -m py_compile`（全 `.py`）
  - `node tests/ci-fast.js`
- **单层独立校验清单**（严禁依赖外部 `test` bind-mount）：
  使用 `unsquashfs -ll` 或单层只读挂载 `mount -t squashfs -o loop,ro <sqfs> <tmp_mnt>` 确认：
  1. 包含 `/opt/beta/pmzrun.js`、`/opt/beta/overlay.js`、全部 `/opt/beta/pmzrt/*.js`（含 `webgl.js`、`postproc.js`、`memguard.js`、`canvas2d.js`、`vfs.js`、`webaudio.js`、`webcompat.js`）；
  2. 包含 `/opt/beta/pmzrt/pmzrt.node` 与 `/usr/share/alsa/alsa.conf`；
  3. 镜像内所有 JS 文件 MD5 与仓库当前 HEAD **100% 一致**；
  4. chroot 内执行 `/usr/bin/node --check /opt/beta/pmzrun.js /opt/beta/overlay.js` 通过。

## 4. 全量部署与同步清单（禁止只传镜像漏传脚本）
同步时必须一次性对齐以下全部文件并校验两端 MD5/SHA256 100% 一致：
- **端口入口**：`scripts/ports/PocketMZ.sh` -> `<ports>/PocketMZ.sh`（LF 换行，`chmod +x`）
- **宿主机脚本（-> `$POCKETMZ_DATA/`）**：
  `pocketmz-env.sh`、`pocketmz-run.sh`、`pocketmz-chroot.sh`、`pocketmz-audio-quirk.sh`、`pocketmz-launcher.py`、`pocketmz-library.py`、`pocketmz-pad.py`、`pocketmz-maint.sh`、`pocketmz-uninstall.sh`、`pocketmz-menu.sh`、`pocketmz-bundle.sh`、`pocketmz-fonts.py`
- **Beta 脚本（-> `$POCKETMZ_DATA/beta/`）**：`beta/run-pmzrun.sh`、`beta/beta-mount.sh`
- **游戏补丁（-> `$POCKETMZ_DATA/patches/`）**：`PocketMZ_Menu.js`、`PocketMZ_PluginFixes.js`、`PocketMZ_Handheld.js`、`PocketMZ_HandheldMV.js`
- **运行时镜像**：`beta-runtime-standalone.sqfs` -> `$POCKETMZ_DATA/beta-runtime.sqfs`（校验 SHA256）
- **清理防覆盖**：核查 `$POCKETMZ_DATA/beta/` 下无残留旧版 `.js` 覆写内置镜像；发版或开箱验收前必须卸载并清理 `test-display-mode` 等临时 bind-mount。

## 5. 真入口非交互验收与发版清单（落实规则 3）
- **必须走真实 `<ports>/PocketMZ.sh` 入口**（严禁手工拼装命令顶替），逐项核验：
  1. `POCKETMZ_DATA` 落盘到真实存储目录，未退化到 `/tmp`；`controlfolder` 命中宿主系统路径；
  2. 非 ES 模式下 `pocketmz-library.py` 生成的 `library.json` 零重复、零缺失误扫、游戏 ID 与存档零漂移；
  3. `pocketmz-audio-quirk.sh` 按 `/proc/device-tree/model` 与 `compatible` 白名单准确命中/不命中；
  4. RG DS Plus 上确认 `portsCtrl.dge` 单实例运行且携带 `PULSE_SERVER`；退出后 `ORPHANS=0`、`runapp=0`、`nds_esckey=0`；
  5. `640x480` / `720x720` / `1024x768` 等分辨率下 `displayMode`、`PMZ_SHADER=sharp->off` 与虚拟鼠标 `Select+L1` 正常。
- **发版前检查**：
  - 正式发版必须同时核对 Beta-only 与 Full 双核心版资产，避免覆盖/删除旧 Release 后断档；
  - 生成 `SHA256SUMS` 并核验 `PocketMZ-beta-only-<VERSION>.tar.gz`、`PocketMZ-full-<VERSION>.tar.gz` 与 `beta-runtime-standalone.sqfs` 完整；
  - **未经用户明确指令，严禁执行 `git push` 或 `gh release`**。
