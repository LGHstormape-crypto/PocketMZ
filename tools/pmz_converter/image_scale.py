"""Opt-in safe image downscaling with strict blacklist for pixel/atlas-sensitive dirs."""

import io
import os

from .decrypt import find_web_root
from .winpath import win_long_path

FORBIDDEN_DIRS = frozenset({
    "tilesets",
    "characters",
    "sv_actors",
    "animations",
    "system",
    "faces",
    "sv_enemies",
})

ALLOWED_DIRS = frozenset({
    "pictures",
    "parallaxes",
    "battlebacks1",
    "battlebacks2",
    "titles1",
    "titles2",
})


def scale_safe_images(game_dir, max_dim=2048, dry_run=False):
    """Downscale only oversized images in ALLOWED_DIRS; never touch FORBIDDEN_DIRS."""
    stats = {
        "enabled": True,
        "maxDim": int(max_dim),
        "scaledCount": 0,
        "savedBytes": 0,
        "skippedForbidden": 0,
        "items": [],
        "warnings": [],
    }
    try:
        from PIL import Image
    except ImportError:
        stats["warnings"].append("Pillow not installed; skipping image downscale")
        return stats

    web_root, _ = find_web_root(game_dir)
    img_root = os.path.join(web_root, "img")
    lp_img_root = win_long_path(img_root)
    lp_game_dir = win_long_path(game_dir)
    if not os.path.isdir(lp_img_root):
        return stats

    for sub in sorted(os.listdir(lp_img_root)):
        sub_low = sub.lower()
        sub_path = os.path.join(lp_img_root, sub)
        if not os.path.isdir(sub_path):
            continue
        if sub_low in FORBIDDEN_DIRS:
            continue
        if sub_low not in ALLOWED_DIRS:
            continue
        for root, _, files in os.walk(sub_path):
            for fn in sorted(files):
                low = fn.lower()
                if not low.endswith((".png", ".jpg", ".jpeg")):
                    continue
                fp = os.path.join(root, fn)
                rel_fp = os.path.relpath(fp, lp_game_dir).replace("\\", "/")
                try:
                    old_size = os.path.getsize(fp)
                    with Image.open(fp) as im:
                        w, h = im.size
                        m = max(w, h)
                        if m <= max_dim:
                            continue
                        ratio = float(max_dim) / float(m)
                        nw = max(1, int(round(w * ratio)))
                        nh = max(1, int(round(h * ratio)))
                        if dry_run:
                            stats["scaledCount"] += 1
                            stats["items"].append({
                                "file": rel_fp,
                                "from": [w, h],
                                "to": [nw, nh],
                            })
                            continue
                        src_im = im
                        if src_im.mode in ("P", "PA", "LA"):
                            src_im = src_im.convert(
                                "RGBA" if ("transparency" in src_im.info or src_im.mode in ("PA", "LA")) else "RGB"
                            )
                        resized = src_im.resize((nw, nh), Image.Resampling.LANCZOS)
                        buf = io.BytesIO()
                        if low.endswith(".png"):
                            resized.save(buf, format="PNG", optimize=True)
                        else:
                            if resized.mode not in ("RGB", "L"):
                                resized = resized.convert("RGB")
                            resized.save(buf, format="JPEG", quality=90, optimize=True)
                        new_data = buf.getvalue()
                        new_size = len(new_data)
                        if new_size < old_size:
                            tmp = fp + ".tmp.%d" % os.getpid()
                            with open(tmp, "wb") as out:
                                out.write(new_data)
                                out.flush()
                                os.fsync(out.fileno())
                            os.replace(tmp, fp)
                            stats["savedBytes"] += (old_size - new_size)
                            stats["scaledCount"] += 1
                            stats["items"].append({
                                "file": rel_fp,
                                "from": [w, h],
                                "to": [nw, nh],
                                "savedBytes": old_size - new_size,
                            })
                except Exception as e:
                    stats["warnings"].append("scale_failed %s: %s" % (rel_fp, e))
    return stats
