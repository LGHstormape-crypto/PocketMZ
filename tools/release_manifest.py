#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Single source-of-truth helper for tools/release-manifest.json."""

import argparse
import fnmatch
import hashlib
import json
import os
import sys
import zipfile

REPO_DEFAULT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MANIFEST_DEFAULT = os.path.join(REPO_DEFAULT, "tools", "release-manifest.json")


def load_manifest(path=MANIFEST_DEFAULT):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def is_forbidden(rel_path, patterns):
    norm = rel_path.replace("\\", "/")
    parts = [p for p in norm.split("/") if p]
    base = parts[-1] if parts else norm
    for pat in patterns:
        if fnmatch.fnmatch(base, pat):
            return True
        if any(fnmatch.fnmatch(part, pat) for part in parts):
            return True
    return False


def _walk_dir_files(abs_root, dst_prefix, excludes, forbidden_patterns):
    items = []
    if not os.path.isdir(abs_root):
        return items
    for dp, dns, fns in os.walk(abs_root):
        dns[:] = sorted(d for d in dns if d not in excludes and not is_forbidden(d, forbidden_patterns))
        for fn in sorted(fns):
            if any(fnmatch.fnmatch(fn, ex) for ex in excludes):
                continue
            fp = os.path.join(dp, fn)
            if not os.path.isfile(fp):
                continue
            rel_sub = os.path.relpath(fp, abs_root).replace("\\", "/")
            if is_forbidden(rel_sub, forbidden_patterns):
                continue
            items.append((fp, f"{dst_prefix}/{rel_sub}"))
    return items


def resolve_data_entries(repo_dir, manifest, include_native=True, include_optional=True):
    """Return list of (src_rel_in_repo, dst_rel_in_data) pairs for runtime data/."""
    pairs = []
    forbidden = manifest.get("forbidden_patterns", [])

    for ent in manifest.get("root_files", []):
        pairs.append((ent["src"], ent["dst"]))
    if include_optional:
        for ent in manifest.get("optional_root_files", []):
            if os.path.isfile(os.path.join(repo_dir, ent["src"])):
                pairs.append((ent["src"], ent["dst"]))

    for fn in manifest.get("scripts_runtime", []):
        pairs.append((f"scripts/{fn}", fn))

    for fn in manifest.get("beta_files", []):
        pairs.append((f"beta/{fn}", f"beta/{fn}"))

    for fn in manifest.get("beta_pmzrt_runtime_js", []):
        pairs.append((f"beta/pmzrt/{fn}", f"beta/pmzrt/{fn}"))

    if include_native:
        for fn in manifest.get("beta_pmzrt_native", []):
            pairs.append((f"beta/pmzrt/{fn}", f"beta/pmzrt/{fn}"))

    patch_excl = set(manifest.get("patches_exclude", []))
    patch_dir = os.path.join(repo_dir, "patches")
    if os.path.isdir(patch_dir):
        for fn in sorted(os.listdir(patch_dir)):
            if fn.startswith("PocketMZ_") and fn.endswith(".js") and fn not in patch_excl:
                pairs.append((f"patches/{fn}", f"patches/{fn}"))

    for d in manifest.get("dirs", []):
        src_abs = os.path.join(repo_dir, d["src"])
        for fp, dst_rel in _walk_dir_files(src_abs, d["dst"], d.get("exclude", []), forbidden):
            src_rel = os.path.relpath(fp, repo_dir).replace("\\", "/")
            pairs.append((src_rel, dst_rel))

    return pairs


PARAMS = "patches/params.json"


def check_patch_params(root):
    with open(os.path.join(root, PARAMS), encoding="utf-8") as f:
        overrides = json.load(f)
    if not isinstance(overrides, dict):
        raise ValueError("plugin overrides must be an object")
    for name in ("LL_StandingPicture", "LL_StandingPictureMV"):
        params = overrides.get(name)
        if not isinstance(params, dict) or any(params.get(k) != "false" for k in ("bootCachePictures", "catheBootPicture")):
            raise ValueError(f"{name} must disable both boot preload flags")


def validate_manifest(repo_dir, manifest, require_native=False):
    errors = []
    forbidden = manifest.get("forbidden_patterns", [])

    pe = manifest.get("port_entry", {})
    if not pe.get("src") or not pe.get("dst"):
        errors.append("missing port_entry.src/dst")
    elif not os.path.isfile(os.path.join(repo_dir, pe["src"])):
        errors.append(f"missing port_entry source: {pe['src']}")

    for req_v in manifest.get("required_vendor_files", []):
        if not os.path.isfile(os.path.join(repo_dir, req_v)):
            errors.append(f"missing required vendor file: {req_v}")

    pairs = resolve_data_entries(repo_dir, manifest, include_native=True, include_optional=False)
    if (PARAMS, PARAMS) not in pairs:
        errors.append(f"missing required runtime mapping: {PARAMS}")
    try:
        check_patch_params(repo_dir)
    except (OSError, ValueError) as exc:
        errors.append(f"invalid {PARAMS}: {exc}")
    seen_dst = {}
    for src_rel, dst_rel in pairs:
        if is_forbidden(src_rel, forbidden) or is_forbidden(dst_rel, forbidden):
            errors.append(f"forbidden file included in manifest: {src_rel} -> {dst_rel}")
        if dst_rel in seen_dst:
            errors.append(f"duplicate dst entry: {dst_rel} ({seen_dst[dst_rel]} vs {src_rel})")
        seen_dst[dst_rel] = src_rel
        src_abs = os.path.join(repo_dir, src_rel)
        is_native = src_rel in {f"beta/pmzrt/{n}" for n in manifest.get("beta_pmzrt_native", [])}
        if not os.path.isfile(src_abs):
            if is_native and not require_native:
                continue
            errors.append(f"missing source file: {src_rel}")
        elif is_native and require_native:
            try:
                with open(src_abs, "rb") as nf:
                    raw = nf.read(64)
            except OSError as exc:
                errors.append(f"cannot read native binary {src_rel}: {exc}")
            else:
                if len(raw) < 20 or raw[:6] != b"\x7fELF\x02\x01" or int.from_bytes(raw[18:20], "little") != 0xB7:
                    errors.append(f"native binary is not 64-bit little-endian EM_AARCH64 ELF: {src_rel}")

    # Ensure every non-test runtime .js in beta/pmzrt is tracked in beta_pmzrt_runtime_js
    pmzrt_dir = os.path.join(repo_dir, "beta", "pmzrt")
    listed_js = set(manifest.get("beta_pmzrt_runtime_js", []))
    if os.path.isdir(pmzrt_dir):
        for fn in sorted(os.listdir(pmzrt_dir)):
            if fn.endswith(".js") and not is_forbidden(fn, forbidden) and fn not in listed_js:
                errors.append(f"unlisted beta/pmzrt runtime JS file: beta/pmzrt/{fn}")

    # Verify executables map to real entries
    execs = manifest.get("executables", [])
    if len(execs) != len(set(execs)):
        errors.append("duplicate entries in executables")
    valid_zip_dsts = {pe.get("dst", "")} | {f"PocketMZ/data/{dst}" for _, dst in pairs}
    for ex in execs:
        if ex not in valid_zip_dsts:
            errors.append(f"executable not present in staged package entries: {ex}")

    return errors


def build_zip(src_dir, out_zip, manifest):
    forbidden = manifest.get("forbidden_patterns", [])
    check_patch_params(os.path.join(src_dir, "PocketMZ", "data"))
    exec_set = set(manifest.get("executables", []))
    entries = []
    for dp, dns, fns in os.walk(src_dir):
        dns.sort()
        for fn in sorted(fns):
            fp = os.path.join(dp, fn)
            arc = os.path.relpath(fp, src_dir).replace("\\", "/")
            if is_forbidden(arc, forbidden):
                raise RuntimeError(f"GATE FAILED: forbidden file in staging: {arc}")
            if arc.endswith(".sh"):
                with open(fp, "rb") as _rf:
                    raw = _rf.read()
                if b"\r\n" in raw:
                    raise RuntimeError(f"GATE FAILED: CRLF found in {arc}")
            entries.append((fp, arc))

    entries.sort(key=lambda x: x[1])
    os.makedirs(os.path.dirname(os.path.abspath(out_zip)), exist_ok=True)
    if os.path.exists(out_zip):
        os.remove(out_zip)

    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for fp, arc in entries:
            zi = zipfile.ZipInfo(arc, date_time=(2026, 1, 1, 0, 0, 0))
            zi.create_system = 3  # Unix
            mode = 0o100755 if (arc in exec_set or arc.endswith(".sh")) else 0o100644
            zi.external_attr = mode << 16
            ctype = zipfile.ZIP_STORED if arc.endswith(".sqfs") else zipfile.ZIP_DEFLATED
            zi.compress_type = ctype
            with open(fp, "rb") as f:
                zf.writestr(zi, f.read(), compress_type=ctype)

    h = hashlib.sha256()
    with open(out_zip, "rb") as f:
        while True:
            chunk = f.read(1048576)
            if not chunk:
                break
            h.update(chunk)
    digest = h.hexdigest()
    with open(out_zip + ".sha256", "w", encoding="utf-8", newline="\n") as f:
        f.write(f"{digest}  {os.path.basename(out_zip)}\n")
    return len(entries), digest


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default=REPO_DEFAULT)
    ap.add_argument("--manifest", default=MANIFEST_DEFAULT)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_val = sub.add_parser("validate")
    p_val.add_argument("--require-native", action="store_true")

    p_list = sub.add_parser("list")
    p_list.add_argument(
        "--kind",
        choices=("pairs", "portmaster-items", "pmzrt-runtime", "executables", "forbidden"),
        required=True,
    )
    p_list.add_argument("--include-native", action="store_true", default=True)
    p_list.add_argument("--no-native", action="store_true")

    p_zip = sub.add_parser("zip")
    p_zip.add_argument("--src", required=True)
    p_zip.add_argument("--out", required=True)

    args = ap.parse_args()
    manifest = load_manifest(args.manifest)

    if args.cmd == "validate":
        errs = validate_manifest(args.repo, manifest, require_native=args.require_native)
        if errs:
            for e in errs:
                print(f"MANIFEST ERROR: {e}", file=sys.stderr)
            return 1
        pairs = resolve_data_entries(args.repo, manifest, include_native=True, include_optional=False)
        print(f"MANIFEST OK ({len(pairs)} data entries, {len(manifest.get('executables', []))} executables)")
        return 0

    if args.cmd == "list":
        inc_native = not args.no_native
        if args.kind == "pairs":
            for s, d in resolve_data_entries(args.repo, manifest, include_native=inc_native, include_optional=True):
                print(f"{s}\t{d}")
        elif args.kind == "portmaster-items":
            items = list(manifest.get("scripts_runtime", []))
            items += [ent["dst"] for ent in manifest.get("root_files", []) if ent["dst"] not in items]
            items += [f"beta/{fn}" for fn in manifest.get("beta_files", [])]
            items += [f"beta/pmzrt/{fn}" for fn in manifest.get("beta_pmzrt_runtime_js", [])]
            items += [f"beta/pmzrt/{fn}" for fn in manifest.get("beta_pmzrt_native", [])]
            items += [d["dst"] for d in manifest.get("dirs", [])]
            items += ["patches"]
            for it in items:
                print(it)
        elif args.kind == "pmzrt-runtime":
            for fn in manifest.get("beta_pmzrt_runtime_js", []):
                print(fn)
            if inc_native:
                for fn in manifest.get("beta_pmzrt_native", []):
                    print(fn)
        elif args.kind == "executables":
            for ex in manifest.get("executables", []):
                print(ex)
        elif args.kind == "forbidden":
            for pat in manifest.get("forbidden_patterns", []):
                print(pat)
        return 0

    if args.cmd == "zip":
        cnt, digest = build_zip(args.src, args.out, manifest)
        print(f"ZIP OK: {args.out} ({cnt} entries, sha256={digest})")
        return 0

    return 2


if __name__ == "__main__":
    sys.exit(main())
