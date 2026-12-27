# SPDX-License-Identifier: GPL-3.0-only
"""PocketMZ 转换器 图形界面：调用 pocketmz-convert.py。"""

import glob
import json
import os
import queue
import shutil
import subprocess
import sys
import threading
import tkinter as tk
import tkinter.font as tkfont
from tkinter import filedialog, messagebox, ttk

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
CLI = os.path.join(HERE, "pocketmz-convert.py")
CONFIG_PATH = os.path.join(os.environ.get("APPDATA") or HERE, "PocketMZ", "converter.json")
DEFAULT_HOST = "rocknix.local"
FFMPEG_MISSING = "未找到 ffmpeg（可用 winget install Gyan.FFmpeg 安装后重开本程序）"


def find_ffmpeg_dir():
    """返回 (是否找到, 需要加入子进程 PATH 的目录或 None)。"""
    if shutil.which("ffmpeg") and shutil.which("ffprobe"):
        return True, None
    local = os.environ.get("LOCALAPPDATA")
    if local:
        cands = [os.path.join(local, "Microsoft", "WinGet", "Links")]
        cands += glob.glob(os.path.join(local, "Microsoft", "WinGet", "Packages",
                                        "Gyan.FFmpeg*", "*", "bin"))
        for d in cands:
            if (os.path.isfile(os.path.join(d, "ffmpeg.exe"))
                    and os.path.isfile(os.path.join(d, "ffprobe.exe"))):
                return True, d
    return False, None


def child_python():
    exe = sys.executable or "python"
    if os.path.basename(exe).lower() == "pythonw.exe":
        cand = os.path.join(os.path.dirname(exe), "python.exe")
        if os.path.isfile(cand):
            return cand
    return exe


def load_config():
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_config(data):
    try:
        os.makedirs(os.path.dirname(CONFIG_PATH), exist_ok=True)
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    except OSError:
        pass


def resolve_converted_game_dir(out_dir, first_input="", ask_dir_fn=None):
    """CV-7: Resolve a valid MV/MZ game dir from _converted (auto-pick single, ask on multiple)."""
    from pmz_converter.transfer import TransferError, validate_game_dir

    base = (out_dir or "").strip()
    if not base and first_input:
        parent = first_input if os.path.isdir(first_input) else os.path.dirname(first_input)
        base = os.path.join(parent, "_converted")
    if not base:
        return ""
    base = os.path.normpath(base)
    if not os.path.isdir(base):
        return ""

    try:
        validate_game_dir(base)
        return base
    except TransferError:
        pass

    valid = []
    try:
        for name in sorted(os.listdir(base)):
            if name.startswith("_"):
                continue
            cand = os.path.join(base, name)
            if not os.path.isdir(cand):
                continue
            try:
                validate_game_dir(cand)
                valid.append(os.path.normpath(cand))
            except TransferError:
                continue
    except OSError:
        pass

    if len(valid) == 1:
        return valid[0]
    if ask_dir_fn is not None:
        picked = ask_dir_fn(initialdir=base)
        return os.path.normpath(picked) if picked else ""
    return valid[0] if valid else ""


def format_pull_corrupt_warning(val):
    """CV-2: Build explicit warning text listing corrupt pulled save slots."""
    bad = val.get("corrupt_files") or []
    lines = [f"- {c.get('path')}: {c.get('reason')}" for c in bad]
    return (
        f"拉取到的存档包含 {len(bad)} 个损坏槽位，请勿直接清空掌机原存档！\n\n"
        + "\n".join(lines)
        + f"\n\n已保存至:\n{val.get('local_dir', '')}\n清单: {val.get('manifest_path', '')}"
    )


class App:
    def __init__(self, root, paths):
        self.root = root
        self.proc = None
        self.q = queue.Queue()
        self.running = False
        self.stopped = False
        self.ffmpeg_ok, self.ffmpeg_dir = find_ffmpeg_dir()
        cfg = load_config()

        root.title("PocketMZ 转换器")
        root.geometry("820x660")
        root.minsize(680, 520)

        self.v_out = tk.StringVar(value=str(cfg.get("out", "")))
        self.v_dry = tk.BooleanVar(value=False)
        self.v_keep = tk.BooleanVar(value=bool(cfg.get("keep_runtime", False)))
        self.v_decrypt = tk.BooleanVar(value=bool(cfg.get("decrypt", True)))
        self.v_fixcase = tk.BooleanVar(value=bool(cfg.get("fix_case", True)))
        self.v_manifest = tk.BooleanVar(value=bool(cfg.get("manifest", True)))
        self.v_downscale = tk.BooleanVar(value=bool(cfg.get("downscale_images", False)))
        self.v_video = tk.BooleanVar(value=bool(cfg.get("video", False)) and self.ffmpeg_ok)
        vh = cfg.get("video_height", "480")
        self.v_vmode = tk.StringVar(value="480" if str(vh) == "480" else "720" if str(vh) == "720" else "custom")
        self.v_vcustom = tk.StringVar(value=str(vh) if self.v_vmode.get() == "custom" else "1080")
        self.v_send = tk.BooleanVar(value=bool(cfg.get("send", False)))
        self.v_host = tk.StringVar(value=str(cfg.get("host", DEFAULT_HOST)) or DEFAULT_HOST)
        self.v_status = tk.StringVar(value="就绪")

        # LAN transfer tab state
        self.tr_busy = False
        self.tr_cancel = threading.Event()
        self.tr_vols = []
        self.tr_saves = []
        self.v_tr_host = tk.StringVar(value=str(cfg.get("tr_host", cfg.get("host", "192.168.31.23"))))
        self.v_tr_port = tk.StringVar(value=str(cfg.get("tr_port", "22")))
        self.v_tr_user = tk.StringVar(value=str(cfg.get("tr_user", "root")))
        self.v_tr_key = tk.StringVar(value=str(cfg.get("tr_key", "")))
        self.v_tr_preset = tk.StringVar(value=str(cfg.get("tr_preset", "auto")))
        self.v_tr_vol = tk.StringVar(value="")
        self.v_tr_src = tk.StringVar(value="")
        self.v_tr_conflict = tk.StringVar(value="abort")
        self.v_tr_info = tk.StringVar(value="尚未连接设备")
        self.v_tr_prog = tk.DoubleVar(value=0.0)
        self.v_tr_speed = tk.StringVar(value="空闲")

        self.build()
        for p in paths:
            self.add_path(p)
        self.update_video_state()
        root.protocol("WM_DELETE_WINDOW", self.on_close)
        self.poll()

    # ---------- UI ----------
    def build(self):
        nb = ttk.Notebook(self.root)
        nb.pack(fill="both", expand=True)
        main = ttk.Frame(nb, padding=8)
        tr_tab = ttk.Frame(nb, padding=8)
        nb.add(main, text="离线转换")
        nb.add(tr_tab, text="局域网直传")
        main.columnconfigure(0, weight=1)
        main.rowconfigure(5, weight=1)
        self._build_transfer_tab(tr_tab)

        # 输入列表
        fin = ttk.LabelFrame(main, text="要转换的压缩包 / 文件夹", padding=6)
        fin.grid(row=0, column=0, sticky="ew")
        fin.columnconfigure(0, weight=1)
        self.lb = tk.Listbox(fin, height=5, selectmode="extended")
        self.lb.grid(row=0, column=0, sticky="nsew")
        sb = ttk.Scrollbar(fin, command=self.lb.yview)
        sb.grid(row=0, column=1, sticky="ns")
        self.lb.config(yscrollcommand=sb.set)
        bf = ttk.Frame(fin)
        bf.grid(row=0, column=2, sticky="n", padx=(6, 0))
        for text, cmd in (("添加压缩包…", self.add_files), ("添加文件夹…", self.add_folder),
                          ("移除所选", self.remove_sel), ("清空", self.clear_all)):
            ttk.Button(bf, text=text, command=cmd).pack(fill="x", pady=1)

        # 输出目录
        fo = ttk.Frame(main)
        fo.grid(row=1, column=0, sticky="ew", pady=(6, 0))
        fo.columnconfigure(1, weight=1)
        ttk.Label(fo, text="输出目录：").grid(row=0, column=0)
        ttk.Entry(fo, textvariable=self.v_out).grid(row=0, column=1, sticky="ew")
        ttk.Button(fo, text="浏览…", command=self.browse_out).grid(row=0, column=2, padx=(6, 0))
        ttk.Label(fo, text="留空 = 输入所在目录\\_converted", foreground="gray").grid(
            row=1, column=1, sticky="w")

        # 选项
        fopt = ttk.LabelFrame(main, text="选项", padding=6)
        fopt.grid(row=2, column=0, sticky="ew", pady=(6, 0))
        ttk.Checkbutton(fopt, text="只检查（不解压、不移动、不发送）", variable=self.v_dry).grid(
            row=0, column=0, columnspan=5, sticky="w")
        ttk.Checkbutton(fopt, text="保留 Windows 运行时文件", variable=self.v_keep).grid(
            row=1, column=0, columnspan=2, sticky="w")
        ttk.Checkbutton(fopt, text="离线解密", variable=self.v_decrypt).grid(
            row=1, column=2, sticky="w")
        ttk.Checkbutton(fopt, text="大小写对齐", variable=self.v_fixcase).grid(
            row=1, column=3, sticky="w")
        ttk.Checkbutton(fopt, text="生成体检清单", variable=self.v_manifest).grid(
            row=1, column=4, sticky="w")
        ttk.Checkbutton(fopt, text="大图降采样（默认 2048px，可能影响差分立绘比例）", variable=self.v_downscale).grid(
            row=2, column=0, columnspan=5, sticky="w", pady=(2, 0))

        self.cb_video = ttk.Checkbutton(fopt, text="转码视频（需要 ffmpeg）", variable=self.v_video,
                                        command=self.update_video_state)
        self.cb_video.grid(row=3, column=0, sticky="w", pady=(2, 0))
        self.rb480 = ttk.Radiobutton(fopt, text="480p", value="480", variable=self.v_vmode,
                                     command=self.update_video_state)
        self.rb720 = ttk.Radiobutton(fopt, text="720p", value="720", variable=self.v_vmode,
                                     command=self.update_video_state)
        self.rbc = ttk.Radiobutton(fopt, text="自定义", value="custom", variable=self.v_vmode,
                                   command=self.update_video_state)
        self.rb480.grid(row=3, column=1, padx=(10, 0), pady=(2, 0))
        self.rb720.grid(row=3, column=2, pady=(2, 0))
        self.rbc.grid(row=3, column=3, pady=(2, 0))
        self.e_vc = ttk.Entry(fopt, textvariable=self.v_vcustom, width=6)
        self.e_vc.grid(row=3, column=4, sticky="w", pady=(2, 0))
        self.l_vnote = ttk.Label(fopt, text="只转比目标高度大的视频，宽度按原比例", foreground="gray")
        self.l_vnote.grid(row=4, column=0, columnspan=5, sticky="w")
        if not self.ffmpeg_ok:
            ttk.Label(fopt, text=FFMPEG_MISSING, foreground="#b00020").grid(
                row=5, column=0, columnspan=5, sticky="w")

        ttk.Checkbutton(fopt, text="转换后推送到掌机", variable=self.v_send,
                        command=self.update_video_state).grid(row=6, column=0, sticky="w", pady=(4, 0))
        self.e_host = ttk.Entry(fopt, textvariable=self.v_host, width=22)
        self.e_host.grid(row=6, column=1, columnspan=3, sticky="w", pady=(4, 0), padx=(10, 0))
        ttk.Label(fopt, text="需要已配置 ssh 密钥登录（推荐改用「局域网直传」标签页）", foreground="gray").grid(
            row=7, column=0, columnspan=5, sticky="w")

        # 按钮
        fb = ttk.Frame(main)
        fb.grid(row=3, column=0, sticky="ew", pady=6)
        self.b_start = ttk.Button(fb, text="开始", command=self.start)
        self.b_start.pack(side="left")
        self.b_stop = ttk.Button(fb, text="停止", command=self.stop, state="disabled")
        self.b_stop.pack(side="left", padx=6)
        ttk.Button(fb, text="打开输出目录", command=self.open_out).pack(side="left")

        ttk.Label(main, text="日志").grid(row=4, column=0, sticky="w")
        fl = ttk.Frame(main)
        fl.grid(row=5, column=0, sticky="nsew")
        fl.columnconfigure(0, weight=1)
        fl.rowconfigure(0, weight=1)
        fams = set(tkfont.families())
        fam = next((f for f in ("MS Gothic", "NSimSun", "SimSun") if f in fams), "TkFixedFont")
        self.log = tk.Text(fl, height=10, state="disabled", wrap="none", font=(fam, 10))
        self.log.grid(row=0, column=0, sticky="nsew")
        ys = ttk.Scrollbar(fl, command=self.log.yview)
        ys.grid(row=0, column=1, sticky="ns")
        xs = ttk.Scrollbar(fl, orient="horizontal", command=self.log.xview)
        xs.grid(row=1, column=0, sticky="ew")
        self.log.config(yscrollcommand=ys.set, xscrollcommand=xs.set)

        ttk.Label(main, textvariable=self.v_status, relief="sunken", anchor="w").grid(
            row=6, column=0, sticky="ew", pady=(6, 0))

    def update_video_state(self):
        if not self.ffmpeg_ok:
            self.v_video.set(False)
            for w in (self.cb_video, self.rb480, self.rb720, self.rbc, self.e_vc):
                w.state(["disabled"])
        else:
            on = self.v_video.get()
            for w in (self.rb480, self.rb720, self.rbc):
                w.state(["!disabled"] if on else ["disabled"])
            self.e_vc.state(["!disabled"] if on and self.v_vmode.get() == "custom" else ["disabled"])
        self.e_host.state(["!disabled"] if self.v_send.get() else ["disabled"])

    # ---------- LAN Transfer tab ----------
    def _build_transfer_tab(self, parent):
        parent.columnconfigure(0, weight=1)
        parent.rowconfigure(2, weight=1)

        fconn = ttk.LabelFrame(parent, text="连接配置", padding=6)
        fconn.grid(row=0, column=0, sticky="ew")
        for c in (1, 3, 5):
            fconn.columnconfigure(c, weight=1 if c == 1 else 0)
        ttk.Label(fconn, text="主机 IP:").grid(row=0, column=0, sticky="w")
        ttk.Entry(fconn, textvariable=self.v_tr_host, width=18).grid(row=0, column=1, sticky="ew", padx=(4, 10))
        ttk.Label(fconn, text="端口:").grid(row=0, column=2, sticky="w")
        ttk.Entry(fconn, textvariable=self.v_tr_port, width=6).grid(row=0, column=3, sticky="w", padx=(4, 10))
        ttk.Label(fconn, text="用户:").grid(row=0, column=4, sticky="w")
        ttk.Entry(fconn, textvariable=self.v_tr_user, width=8).grid(row=0, column=5, sticky="w", padx=(4, 10))
        ttk.Label(fconn, text="预设:").grid(row=0, column=6, sticky="w")
        ttk.Combobox(fconn, textvariable=self.v_tr_preset, values=("auto", "bananaos", "rocknix", "custom"),
                     state="readonly", width=10).grid(row=0, column=7, padx=(4, 0))
        ttk.Label(fconn, text="私钥:").grid(row=1, column=0, sticky="w", pady=(6, 0))
        ttk.Entry(fconn, textvariable=self.v_tr_key).grid(row=1, column=1, columnspan=5, sticky="ew", padx=(4, 6), pady=(6, 0))
        ttk.Button(fconn, text="浏览…", command=self._tr_browse_key).grid(row=1, column=6, pady=(6, 0))
        self.b_tr_probe = ttk.Button(fconn, text="测试连接与容量", command=self._tr_probe)
        self.b_tr_probe.grid(row=1, column=7, padx=(6, 0), pady=(6, 0))
        ttk.Label(fconn, textvariable=self.v_tr_info, foreground="#1e4a7a").grid(
            row=2, column=0, columnspan=8, sticky="w", pady=(4, 0))

        fpush = ttk.LabelFrame(parent, text="推送游戏", padding=6)
        fpush.grid(row=1, column=0, sticky="ew", pady=(8, 0))
        fpush.columnconfigure(1, weight=1)
        ttk.Label(fpush, text="目标卷:").grid(row=0, column=0, sticky="w")
        self.cb_tr_vol = ttk.Combobox(fpush, textvariable=self.v_tr_vol, state="readonly", width=36)
        self.cb_tr_vol.grid(row=0, column=1, sticky="w", padx=(4, 8))
        ttk.Label(fpush, text="同名策略:").grid(row=0, column=2, sticky="w")
        ttk.Combobox(fpush, textvariable=self.v_tr_conflict, values=("abort", "rename", "overwrite"),
                     state="readonly", width=10).grid(row=0, column=3, padx=(4, 0))
        ttk.Label(fpush, text="本地游戏:").grid(row=1, column=0, sticky="w", pady=(6, 0))
        ttk.Entry(fpush, textvariable=self.v_tr_src).grid(row=1, column=1, sticky="ew", padx=(4, 6), pady=(6, 0))
        ttk.Button(fpush, text="浏览…", command=self._tr_browse_game).grid(row=1, column=2, pady=(6, 0))
        ttk.Button(fpush, text="使用转换输出", command=self._tr_use_conv_out).grid(row=1, column=3, padx=(4, 0), pady=(6, 0))
        self.pb_tr = ttk.Progressbar(fpush, variable=self.v_tr_prog, maximum=100.0)
        self.pb_tr.grid(row=2, column=0, columnspan=4, sticky="ew", pady=(8, 2))
        fbp = ttk.Frame(fpush)
        fbp.grid(row=3, column=0, columnspan=4, sticky="ew")
        self.b_tr_push = ttk.Button(fbp, text="推送游戏", command=self._tr_push_game)
        self.b_tr_push.pack(side="left")
        self.b_tr_cancel = ttk.Button(fbp, text="取消", command=self._tr_do_cancel, state="disabled")
        self.b_tr_cancel.pack(side="left", padx=6)
        ttk.Label(fbp, textvariable=self.v_tr_speed, foreground="gray").pack(side="left", padx=(8, 0))

        fsave = ttk.LabelFrame(parent, text="存档管理（回推前强制在掌机创建 pre-push 快照）", padding=6)
        fsave.grid(row=2, column=0, sticky="nsew", pady=(8, 0))
        fsave.columnconfigure(0, weight=1)
        fsave.rowconfigure(0, weight=1)
        cols = ("vol", "game", "files", "size", "dir")
        self.tv_saves = ttk.Treeview(fsave, columns=cols, show="headings", height=8)
        for cid, txt, w in (("vol", "卷", 70), ("game", "游戏", 220), ("files", "文件", 55), ("size", "大小", 80), ("dir", "远端路径", 280)):
            self.tv_saves.heading(cid, text=txt)
            self.tv_saves.column(cid, width=w, anchor="w")
        self.tv_saves.grid(row=0, column=0, sticky="nsew")
        sv_sb = ttk.Scrollbar(fsave, command=self.tv_saves.yview)
        sv_sb.grid(row=0, column=1, sticky="ns")
        self.tv_saves.config(yscrollcommand=sv_sb.set)
        fbs = ttk.Frame(fsave)
        fbs.grid(row=1, column=0, columnspan=2, sticky="ew", pady=(6, 0))
        self.b_tr_refresh_saves = ttk.Button(fbs, text="刷新存档列表", command=self._tr_probe)
        self.b_tr_refresh_saves.pack(side="left")
        self.b_tr_pull_save = ttk.Button(fbs, text="拉取备份到 PC", command=self._tr_pull_save)
        self.b_tr_pull_save.pack(side="left", padx=6)
        self.b_tr_push_save = ttk.Button(fbs, text="安全回推到掌机", command=self._tr_push_save)
        self.b_tr_push_save.pack(side="left")

    def _tr_cfg(self):
        from pmz_converter.transfer import DeviceConfig
        try:
            port = int(self.v_tr_port.get().strip() or "22")
        except ValueError:
            port = 22
        return DeviceConfig(
            host=self.v_tr_host.get().strip(),
            port=port,
            user=self.v_tr_user.get().strip() or "root",
            key_path=self.v_tr_key.get().strip(),
            preset=self.v_tr_preset.get().strip() or "auto",
        )

    def _tr_set_busy(self, busy):
        self.tr_busy = busy
        st_idle = ["disabled"] if busy else ["!disabled"]
        st_busy = ["!disabled"] if busy else ["disabled"]
        for w in (self.b_tr_probe, self.b_tr_push, self.b_tr_refresh_saves, self.b_tr_pull_save, self.b_tr_push_save):
            w.state(st_idle)
        self.b_tr_cancel.state(st_busy)

    def _tr_browse_key(self):
        f = filedialog.askopenfilename(title="选择 SSH 私钥文件")
        if f:
            self.v_tr_key.set(os.path.normpath(f))

    def _tr_browse_game(self):
        d = filedialog.askdirectory(title="选择本地 MV/MZ 游戏目录")
        if d:
            self.v_tr_src.set(os.path.normpath(d))

    def _tr_use_conv_out(self):
        first = self.lb.get(0) if self.lb.size() else ""
        picked = resolve_converted_game_dir(
            self.v_out.get().strip(),
            first_input=first,
            ask_dir_fn=lambda initialdir: filedialog.askdirectory(
                title="选择要推送的已转换游戏目录", initialdir=initialdir
            ),
        )
        if picked:
            self.v_tr_src.set(picked)
        else:
            messagebox.showinfo("未找到游戏目录", "输出目录中未检测到有效的 MV/MZ 游戏子目录，请先转换或手动选择。")

    def _tr_do_cancel(self):
        self.tr_cancel.set()
        self.v_tr_speed.set("正在取消…")

    def _tr_selected_vol_id(self):
        idx = self.cb_tr_vol.current()
        if 0 <= idx < len(self.tr_vols):
            return self.tr_vols[idx]["id"]
        return None

    def _tr_probe(self):
        if self.tr_busy:
            return
        self.save_options()
        cfg = self._tr_cfg()
        self.tr_cancel.clear()
        self._tr_set_busy(True)
        self.v_tr_info.set("正在探测设备…")
        def work():
            try:
                from pmz_converter.transfer import probe_device
                self.q.put(("tr_probe_ok", probe_device(cfg)))
            except Exception as e:
                self.q.put(("tr_err", str(e)))
        threading.Thread(target=work, daemon=True).start()

    def _tr_push_game(self):
        if self.tr_busy:
            return
        src = self.v_tr_src.get().strip()
        if not src:
            messagebox.showinfo("未选择游戏", "请先选择要推送的本地 MV/MZ 游戏目录。")
            return
        conflict = self.v_tr_conflict.get()
        if conflict == "overwrite":
            if not messagebox.askyesno("确认覆盖", "将覆盖掌机上同名游戏目录（不会触碰存档），是否继续？"):
                return
        self.save_options()
        cfg = self._tr_cfg()
        vid = self._tr_selected_vol_id()
        self.tr_cancel.clear()
        self.v_tr_prog.set(0.0)
        self.v_tr_speed.set("准备传输…")
        self._tr_set_busy(True)
        def work():
            try:
                from pmz_converter.transfer import push_game
                res = push_game(
                    cfg, src, volume=vid, conflict=conflict,
                    cancel_event=self.tr_cancel,
                    progress_cb=lambda p: self.q.put(("tr_prog", p)),
                )
                self.q.put(("tr_push_ok", res))
            except Exception as e:
                self.q.put(("tr_err", str(e)))
        threading.Thread(target=work, daemon=True).start()

    def _tr_selected_save(self):
        sel = self.tv_saves.selection()
        if not sel:
            return None
        try:
            idx = int(sel[0])
            return self.tr_saves[idx]
        except (ValueError, IndexError):
            return None

    def _tr_pull_save(self):
        if self.tr_busy:
            return
        entry = self._tr_selected_save()
        if not entry:
            messagebox.showinfo("未选择存档", "请先在存档列表中选中一款游戏。")
            return
        out = filedialog.askdirectory(title="选择 PC 存档备份输出目录")
        if not out:
            return
        cfg = self._tr_cfg()
        self.tr_cancel.clear()
        self._tr_set_busy(True)
        self.v_tr_speed.set("正在拉取存档…")
        def work():
            try:
                from pmz_converter.transfer import pull_save
                res = pull_save(
                    cfg, entry["game_id"], out, volume=entry["volume_id"],
                    cancel_event=self.tr_cancel,
                )
                self.q.put(("tr_pull_ok", res))
            except Exception as e:
                self.q.put(("tr_err", str(e)))
        threading.Thread(target=work, daemon=True).start()

    def _tr_push_save(self):
        if self.tr_busy:
            return
        entry = self._tr_selected_save()
        if not entry:
            messagebox.showinfo("未选择存档", "请先在存档列表中选中一款游戏。")
            return
        local_dir = filedialog.askdirectory(title="选择本地 save 目录")
        if not local_dir:
            return
        if not messagebox.askyesno(
            "确认安全回推存档",
            f"将把本地存档回推至 {entry['game_id']} ({entry['volume_label']})。\n"
            "回推前会自动在掌机创建 pre-push 备份快照，是否继续？",
        ):
            return
        cfg = self._tr_cfg()
        self.tr_cancel.clear()
        self._tr_set_busy(True)
        self.v_tr_speed.set("正在创建 pre-push 快照并回推…")
        def work():
            try:
                from pmz_converter.transfer import push_save
                res = push_save(
                    cfg, entry["game_id"], local_dir, volume=entry["volume_id"],
                    cancel_event=self.tr_cancel,
                )
                self.q.put(("tr_push_save_ok", res))
            except Exception as e:
                self.q.put(("tr_err", str(e)))
        threading.Thread(target=work, daemon=True).start()

    # ---------- input list ----------
    def add_path(self, p):
        p = os.path.normpath(p)
        if p not in self.lb.get(0, "end"):
            self.lb.insert("end", p)

    def add_files(self):
        fs = filedialog.askopenfilenames(
            title="选择游戏压缩包",
            filetypes=[("压缩包", "*.zip *.7z *.rar"), ("所有文件", "*.*")])
        for f in fs:
            self.add_path(f)

    def add_folder(self):
        d = filedialog.askdirectory(title="选择游戏文件夹或包含它们的文件夹")
        if d:
            self.add_path(d)

    def remove_sel(self):
        for i in reversed(self.lb.curselection()):
            self.lb.delete(i)

    def clear_all(self):
        self.lb.delete(0, "end")

    def browse_out(self):
        d = filedialog.askdirectory(title="选择输出目录")
        if d:
            self.v_out.set(os.path.normpath(d))

    # ---------- args / config ----------
    def video_height(self):
        """返回高度整数；自定义无效时弹窗并返回 None。"""
        m = self.v_vmode.get()
        if m != "custom":
            return int(m)
        s = self.v_vcustom.get().strip()
        try:
            h = int(s)
            if 144 <= h <= 2160:
                return h
        except ValueError:
            pass
        messagebox.showerror("自定义高度无效", "视频高度必须是 144–2160 之间的整数。")
        return None

    def build_args(self, paths):
        args = []
        out = self.v_out.get().strip()
        if out:
            args += ["--out", out]
        if self.v_dry.get():
            args.append("--dry-run")
        if self.v_keep.get():
            args.append("--keep-runtime")
        args.append("--decrypt" if self.v_decrypt.get() else "--no-decrypt")
        args.append("--fix-case" if self.v_fixcase.get() else "--no-fix-case")
        args.append("--manifest" if self.v_manifest.get() else "--no-manifest")
        if self.v_downscale.get():
            args.append("--downscale-images")
        if self.v_video.get():
            h = self.video_height()
            if h is None:
                return None
            args += ["--video", "--video-height", str(h)]
        if self.v_send.get():
            args += ["--send", self.v_host.get().strip() or DEFAULT_HOST]
        return args + list(paths)

    def save_options(self):
        m = self.v_vmode.get()
        vh = m if m != "custom" else self.v_vcustom.get().strip()
        save_config({"out": self.v_out.get().strip(), "video": self.v_video.get(),
                     "video_height": vh, "send": self.v_send.get(),
                     "host": self.v_host.get().strip() or DEFAULT_HOST,
                     "keep_runtime": self.v_keep.get(),
                     "decrypt": self.v_decrypt.get(),
                     "fix_case": self.v_fixcase.get(),
                     "manifest": self.v_manifest.get(),
                     "downscale_images": self.v_downscale.get(),
                     "tr_host": self.v_tr_host.get().strip(),
                     "tr_port": self.v_tr_port.get().strip() or "22",
                     "tr_user": self.v_tr_user.get().strip() or "root",
                     "tr_key": self.v_tr_key.get().strip(),
                     "tr_preset": self.v_tr_preset.get().strip() or "auto"})

    # ---------- run ----------
    def put_log(self, text):
        self.log.config(state="normal")
        self.log.insert("end", text)
        self.log.see("end")
        self.log.config(state="disabled")

    def start(self):
        if self.running:
            return
        paths = list(self.lb.get(0, "end"))
        if not paths:
            messagebox.showinfo("没有输入", "请先添加压缩包或文件夹。")
            return
        args = self.build_args(paths)
        if args is None:
            return
        self.save_options()
        cmd = [child_python(), "-u", CLI] + args
        env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
        if self.ffmpeg_dir:
            env["PATH"] = self.ffmpeg_dir + os.pathsep + env.get("PATH", "")
        self.put_log("> " + " ".join(cmd[2:]) + "\n")
        try:
            self.proc = subprocess.Popen(
                cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                env=env, creationflags=subprocess.CREATE_NO_WINDOW)
        except OSError as e:
            messagebox.showerror("无法启动", str(e))
            return
        self.running = True
        self.stopped = False
        self.b_start.state(["disabled"])
        self.b_stop.state(["!disabled"])
        self.v_status.set("正在运行…")
        threading.Thread(target=self.reader, args=(self.proc,), daemon=True).start()

    def reader(self, proc):
        try:
            for raw in proc.stdout:
                self.q.put(("line", raw.decode("utf-8", errors="replace")))
        except Exception as e:  # noqa: BLE001
            self.q.put(("line", "读取输出出错：%s\n" % e))
        code = proc.wait()
        self.q.put(("done", code))

    def poll(self):
        try:
            while True:
                kind, val = self.q.get_nowait()
                if kind == "line":
                    self.put_log(val)
                elif kind == "done":
                    self.on_done(val)
                elif kind == "tr_probe_ok":
                    self._tr_set_busy(False)
                    self.tr_vols = val.get("volumes") or []
                    labels = [f"{v['label']} — 可用 {v['free_bytes']/1048576:.0f} MB" for v in self.tr_vols]
                    self.cb_tr_vol["values"] = labels
                    if labels and self.cb_tr_vol.current() < 0:
                        self.cb_tr_vol.current(0)
                    self.tr_saves = val.get("saves") or []
                    for row in self.tv_saves.get_children():
                        self.tv_saves.delete(row)
                    for idx, s in enumerate(self.tr_saves):
                        self.tv_saves.insert("", "end", iid=str(idx), values=(
                            s["volume_id"], s["game_id"], s["file_count"],
                            f"{s['total_bytes']/1024:.1f} KB", s["save_dir"],
                        ))
                    self.v_tr_info.set(
                        f"已连接 {val['host']} ({val['firmware']}) | 游戏 {len(val.get('games') or [])} | 存档 {len(self.tr_saves)}"
                    )
                    self.v_tr_speed.set("连接就绪")
                elif kind == "tr_prog":
                    tot = max(val.get("bytes_total", 1), 1)
                    pct = val.get("bytes_done", 0) * 100.0 / tot
                    self.v_tr_prog.set(pct)
                    spd = val.get("speed_bps", 0) / 1048576
                    self.v_tr_speed.set(f"{pct:.0f}% ({val.get('files_done', 0)}/{val.get('files_total', 0)}) {spd:.2f} MB/s")
                elif kind == "tr_push_ok":
                    self._tr_set_busy(False)
                    self.v_tr_prog.set(100.0)
                    self.v_tr_speed.set("推送完成")
                    messagebox.showinfo("推送完成", f"已推送至: {val['remote_dir']}")
                elif kind == "tr_pull_ok":
                    self._tr_set_busy(False)
                    if val.get("has_corrupt"):
                        self.v_tr_speed.set("拉取完成（含损坏存档）")
                        messagebox.showwarning("检测到损坏存档", format_pull_corrupt_warning(val))
                    else:
                        self.v_tr_speed.set("拉取完成")
                        messagebox.showinfo("拉取完成", f"已备份至:\n{val['local_dir']}\n清单: {val['manifest_path']}")
                elif kind == "tr_push_save_ok":
                    self._tr_set_busy(False)
                    self.v_tr_speed.set("回推完成")
                    messagebox.showinfo("回推完成", f"已安全回推 {val['files_pushed']} 个文件。\npre-push 快照: {val['pre_push_backup']}")
                elif kind == "tr_err":
                    self._tr_set_busy(False)
                    self.v_tr_speed.set("失败")
                    messagebox.showerror("传输失败", val)
        except queue.Empty:
            pass
        self.root.after(100, self.poll)

    def on_done(self, code):
        self.put_log("完成（退出码 %s）\n" % code)
        self.running = False
        self.proc = None
        self.b_start.state(["!disabled"])
        self.b_stop.state(["disabled"])
        self.v_status.set("已停止（退出码 %s）" % code if self.stopped else "完成（退出码 %s）" % code)

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.stopped = True
            self.put_log("正在停止…\n")
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(self.proc.pid)],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           creationflags=subprocess.CREATE_NO_WINDOW)

    def open_out(self):
        d = self.v_out.get().strip()
        if not d:
            first = self.lb.get(0) if self.lb.size() else ""
            if first:
                base = first if os.path.isdir(first) else os.path.dirname(first)
                d = os.path.join(base, "_converted")
        if d and os.path.isdir(d):
            try:
                os.startfile(d)
            except OSError:
                pass

    def on_close(self):
        if self.running:
            if not messagebox.askyesno("正在运行", "转换仍在进行，确定退出并停止吗？"):
                return
            self.stop()
        if self.tr_busy:
            if not messagebox.askyesno("正在传输", "局域网传输仍在进行，确定取消传输并退出吗？"):
                return
            self.tr_cancel.set()
        self.root.destroy()


def main():
    root = tk.Tk()
    app = App(root, sys.argv[1:])
    if os.environ.get("POCKETMZ_GUI_SELFTEST"):
        sample = ["C:\\games\\a.zip"]
        app.v_video.set(app.ffmpeg_ok)
        app.v_vmode.set("720")
        app.v_send.set(True)
        app.v_keep.set(True)
        print("ffmpeg:", app.ffmpeg_ok, app.ffmpeg_dir)
        print("python:", child_python())
        print("args:", app.build_args(sample))
        root.after(1000, root.destroy)
    root.mainloop()


if __name__ == "__main__":
    main()
