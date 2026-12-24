# Third-Party Licenses / 第三方组件许可证

PocketMZ 自研代码（自本仓库切换提交及后续 Release 起）采用 **GNU General Public License v3.0 (`GPL-3.0-only`)** 开源，详见 [LICENSE](LICENSE)。  
本仓库源码中**仅内嵌（vendor）纯 Python 的 `scripts/vendor/sdl2`（PySDL2 `0.9.15` 核心模块，CC0 1.0 / Public Domain / zlib）**以确保无系统 `python3-sdl2` 的掌机固件可开箱启动，不提交其他第三方源码或二进制分发镜像；以下列出构建期、运行期链接以及 Release 分发镜像中包含的第三方组件及其许可证。

> 注：未在仓库脚本中固定版本号或上游 URL 的条目已标注 `待核对`；分发镜像内的完整 Debian 软件包版权文本与版本清单会在打包时由 [`scripts/pocketmz-licenses.sh`](scripts/pocketmz-licenses.sh) 自动收集到镜像 `/usr/share/pocketmz/third-party/copyright.txt.gz` 与发布包 `THIRD-PARTY.txt`。

---

## 一、仓库直接依赖与构建/运行期链接库

| 组件 | 许可证 | 使用方式与对应仓库位置 | 备注 |
| --- | --- | --- | --- |
| **Node.js N-API (`node_api.h`, Node 24)** | MIT | 原生扩展 `pmzrt.node` 编译头文件与宿主运行时 ABI（[`beta/pmzrt/build.sh`](beta/pmzrt/build.sh)） | 动态加载，未内嵌源码 |
| **SDL2** | zlib | 动态链接（`pkg-config sdl2`，[`beta/pmzrt/build.sh`](beta/pmzrt/build.sh)） | 窗口、输入与音频输出 |
| **Khronos GLES2/3 Headers & Mesa** | MIT（含少量 BSD/SGI 兼容条款） | GLES 头文件 + 动态加载；可选精简 Panfrost Mesa `25.0.7` 交叉编译（[`tools/build-slim-deps.sh`](tools/build-slim-deps.sh)） | 运行期通过 `SDL_GL_GetProcAddress` 解析 |
| **libpng** | libpng License | 动态链接（[`beta/pmzrt/build.sh`](beta/pmzrt/build.sh)） | PNG 解码 |
| **libjpeg-turbo (`libjpeg`)** | IJG / BSD-3-Clause / zlib | 动态链接（[`beta/pmzrt/build.sh`](beta/pmzrt/build.sh)） | JPEG 解码 |
| **libwebp** | BSD-3-Clause | 动态链接（[`beta/pmzrt/build.sh`](beta/pmzrt/build.sh)） | WebP 解码 |
| **Cairo** | LGPL-2.1-only OR MPL-1.1 | 动态链接（[`beta/pmzrt/build.sh`](beta/pmzrt/build.sh)） | 2D Canvas 绘制 |
| **Pango / PangoCairo** | LGPL-2.0-or-later | 动态链接（[`beta/pmzrt/build.sh`](beta/pmzrt/build.sh)） | 文本排版 |
| **Fontconfig** | MIT | 动态链接（[`beta/pmzrt/build.sh`](beta/pmzrt/build.sh)） | 字体匹配 |
| **FreeType 2** | FTL OR GPL-2.0-or-later | 动态链接（[`beta/pmzrt/build.sh`](beta/pmzrt/build.sh)） | 字体栅格化 |
| **libvorbisfile** | BSD-3-Clause | 动态链接（[`beta/pmzrt/build.sh`](beta/pmzrt/build.sh)） | Ogg Vorbis 音频流式解码 |
| **FFmpeg (`7.1`)** | LGPL-2.1-or-later（精简构建）/ GPL-2.0+ or LGPL-2.1+（Debian 包） | 动态链接 `libavformat` / `libavcodec` / `libswresample` / `libswscale` / `libavutil`；[`tools/build-slim-deps.sh`](tools/build-slim-deps.sh) 以 `--disable-everything` 仅启解码且未启 `--enable-gpl` | 视频解码 |
| **Python 3 标准库（含 `tkinter`）** | PSF-2.0 | PC 转换器与掌机脚本运行环境（[`tools/pocketmz-convert.py`](tools/pocketmz-convert.py)、[`tools/pocketmz-convert-gui.pyw`](tools/pocketmz-convert-gui.pyw)、[`scripts/`](scripts/)） | 宿主系统提供 |
| **evbunpack**（可选外部 CLI） | 待核对 | PC 转换器按需调用外部命令解包 Enigma Virtual Box（未内嵌于仓库） | 由用户自行安装 |
| **ffmpeg**（可选外部 CLI） | LGPL-2.1+ / GPL-2.0+（视用户安装构建而定） | PC 转换器按需调用外部命令转码视频（未内嵌于仓库） | 由用户自行安装 |

---

## 二、二进制分发镜像与发行包上游组件

| 分发产物 | 包含的第三方组件 | 许可证 | 构建与声明收集脚本 |
| --- | --- | --- | --- |
| **`beta-runtime.sqfs`** | Debian 13 (`trixie`, `aarch64`) 抽取的 `nodejs`、`libnode137`、`libc6`、`libsdl2`、`libvorbisfile`、`libwayland-*`、`libpulse0`、`libasound2t64`、Cairo/Pango/FreeType/Fontconfig/libpng/libjpeg/libwebp/FFmpeg 等系统包 | 各自 Debian 上游许可证（GPL/LGPL/MIT/BSD/zlib 等） | [`beta/beta-image.sh`](beta/beta-image.sh) |
| **`rootfs.sqfs`** | Debian 13 (`trixie`, `aarch64`) 运行时包；**NW.js**（内含 Chromium `157.0.8103.39` 与 Node.js `v26.12.1`，具体版本以打包生成清单为准）；**Noto Sans CJK** (`fonts-noto-cjk`)；纯 Python **fontTools**（版本待核对）；可选精简 Panfrost **Mesa `25.0.7`** | NW.js (MIT) + Chromium (BSD-3-Clause 等) + Node.js (MIT)；Noto CJK (SIL OFL 1.1)；fontTools (MIT)；Mesa (MIT) | [`scripts/pocketmz-pack.sh`](scripts/pocketmz-pack.sh)、[`scripts/pocketmz-licenses.sh`](scripts/pocketmz-licenses.sh)、[`tools/build-slim-deps.sh`](tools/build-slim-deps.sh) |
| **`PocketMZ-ports-*.zip` / `PocketMZ-BananaOS-DS-*.zip`** | 上述运行镜像（`beta-runtime.sqfs`、完整版含 `rootfs.sqfs`）、`THIRD-PARTY.txt`（仅完整版打包生成）、以及启动器菜单运行期 **`scripts/vendor/sdl2`**（PySDL2 `0.9.15` 核心模块，纯 Python，无 `ext/`/`test/`/`__pycache__`，已随仓库提交） | PySDL2 核心模块：CC0 1.0 / Public Domain / zlib（详见 [`scripts/vendor/README.txt`](scripts/vendor/README.txt) 与 https://github.com/py-sdl/py-sdl2） | [`tools/build-bananaos-release.sh`](tools/build-bananaos-release.sh)、[`scripts/pocketmz-bundle.sh`](scripts/pocketmz-bundle.sh)、[`scripts/pocketmz-licenses.sh`](scripts/pocketmz-licenses.sh) |
