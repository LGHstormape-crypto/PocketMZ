#!/usr/bin/env python3
"""Regression tests for pocketmz-library.py root & entry inode deduplication."""
import importlib.util
import json
import os
import sys
import tempfile
from unittest import mock

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
LIB_PATH = os.path.join(REPO, "scripts", "pocketmz-library.py")


def load_lib():
    spec = importlib.util.spec_from_file_location("pocketmz_library_test", LIB_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def make_mz_game(game_dir, title="Test Game"):
    os.makedirs(os.path.join(game_dir, "js"), exist_ok=True)
    os.makedirs(os.path.join(game_dir, "data"), exist_ok=True)
    with open(os.path.join(game_dir, "index.html"), "w", encoding="utf-8") as f:
        f.write("<!doctype html>")
    with open(os.path.join(game_dir, "js", "rmmz_core.js"), "w", encoding="utf-8") as f:
        f.write("// rmmz")
    with open(os.path.join(game_dir, "data", "System.json"), "w", encoding="utf-8") as f:
        json.dump({"gameTitle": title, "locale": "ja_JP"}, f)


def test_real_duplicate_roots_and_case_variants():
    lib = load_lib()
    with tempfile.TemporaryDirectory() as tmp:
        roms = os.path.join(tmp, "storage", "roms")
        rm_lower = os.path.join(roms, "rpgmaker")
        gdir = os.path.join(rm_lower, "MyGame")
        make_mz_game(gdir, "My Game")

        out_dir = os.path.join(tmp, "out")
        rz_dir = os.path.join(tmp, "rz")
        lib.RZ = rz_dir
        lib.OUT = out_dir

        candidates = [
            ("rpgmaker", os.path.join(roms, "rpgmaker")),
            ("rpgmaker", os.path.join(roms, "RPGMAKER")),
            ("rpgmaker", os.path.join(roms, "RpgMaker")),
            ("rpgmaker", rm_lower),
        ]

        # On Linux/POSIX (and Windows with DevMode), also cover real directory symlinks
        symlink_ok = False
        alias_roms = os.path.join(tmp, "roms")
        nested_alias = os.path.join(rm_lower, "AliasLink")
        try:
            os.symlink(roms, alias_roms, target_is_directory=True)
            os.symlink(gdir, nested_alias, target_is_directory=True)
            symlink_ok = True
            candidates.insert(0, ("rpgmaker", os.path.join(alias_roms, "rpgmaker")))
            candidates.insert(1, ("rpgmaker", os.path.join(alias_roms, "RPGMAKER")))
        except OSError:
            pass

        lib.ROOTS = candidates
        lib.main()

        with open(os.path.join(out_dir, "library.json"), encoding="utf-8") as f:
            data = json.load(f)
        games = data["games"]
        assert len(games) == 1, f"expected 1 game, got {len(games)}: {games}"
        canon_gdir = lib._canonical_root(gdir)
        assert games[0]["dir"] == canon_gdir, (games[0]["dir"], canon_gdir)
        assert games[0]["id"] == lib.game_id(canon_gdir), (games[0]["id"], lib.game_id(canon_gdir))
        if symlink_ok:
            # Verify POCKETMZ_ROMS pointing at symlink /tmp/.../roms resolves to canonical real path
            with mock.patch.dict(os.environ, {"POCKETMZ_ROMS": alias_roms}):
                roots = lib._detect_roots()
            assert roots == [("rpgmaker", lib._canonical_root(rm_lower))], roots


def test_simulated_exfat_and_symlink_alias():
    lib = load_lib()
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = os.path.join(tmp, "out")
        rz_dir = os.path.join(tmp, "rz")
        lib.RZ = rz_dir
        lib.OUT = out_dir

        storage_roms = "/storage/roms"
        roms_link = "/roms"
        game_canon = "/storage/roms/rpgmaker/Bench_MV"
        game_aliases = [
            "/roms/rpgmaker/Bench_MV",
            "/roms/RPGMAKER/Bench_MV",
            "/roms/RpgMaker/Bench_MV",
            "/storage/roms/RPGMAKER/Bench_MV",
            "/storage/roms/rpgmaker/NestedAlias/Bench_MV",
            game_canon,
        ]

        inode_map = {
            "/storage/roms": (45857, 100),
            "/storage/roms/rpgmaker": (45857, 1884),
            "/storage/roms/rpgmaker/bench_mv": (45857, 9001),
            "/storage/roms/rpgmaker/nestedalias/bench_mv": (45857, 9001),
        }

        def _norm_exfat(p):
            np = p.replace("\\", "/")
            if np == "/roms":
                return "/storage/roms"
            if np.startswith("/roms/"):
                np = "/storage/roms" + np[5:]
            if np == "/storage/roms" or np.startswith("/storage/roms/"):
                return np.lower()
            return None

        orig_stat = os.stat
        orig_isdir = os.path.isdir
        orig_realpath = os.path.realpath
        orig_listdir = os.listdir

        def fake_stat(p, *args, **kwargs):
            key = _norm_exfat(p)
            if key in inode_map:
                dev, ino = inode_map[key]
                return os.stat_result((0o40755, ino, dev, 1, 0, 0, 0, 0, 0, 0))
            if key is not None:
                raise FileNotFoundError(p)
            return orig_stat(p, *args, **kwargs)

        def fake_isdir(p):
            key = _norm_exfat(p)
            if key is not None:
                return key in inode_map
            return orig_isdir(p)

        def fake_realpath(p):
            np = p.replace("\\", "/")
            if np == "/roms" or np.startswith("/roms/"):
                np = "/storage/roms" + np[5:]
            if np.lower() == "/storage/roms/rpgmaker/nestedalias/bench_mv":
                return game_canon
            if np == "/storage/roms" or np.startswith("/storage/roms/"):
                return np
            return orig_realpath(p)

        def fake_listdir(p):
            key = _norm_exfat(p)
            if key == "/storage/roms":
                return ["rpgmaker"]
            if key == "/storage/roms/rpgmaker":
                return ["Bench_MV"]
            if key is not None:
                raise FileNotFoundError(p)
            return orig_listdir(p)

        with mock.patch.dict(os.environ, {"POCKETMZ_ROMS": roms_link}), \
             mock.patch("os.path.isdir", side_effect=fake_isdir), \
             mock.patch("os.stat", side_effect=fake_stat), \
             mock.patch("os.path.realpath", side_effect=fake_realpath), \
             mock.patch("os.listdir", side_effect=fake_listdir):
            roots = lib._detect_roots()
            assert roots == [("rpgmaker", "/storage/roms/rpgmaker")], f"got {roots}"

            lib.ROOTS = [
                ("rpgmaker", "/roms/RPGMAKER"),
                ("rpgmaker", "/roms/RpgMaker"),
                ("rpgmaker", "/storage/roms/rpgmaker"),
            ]
            found_aliases = [(ga, ga, "MV") for ga in game_aliases]
            with mock.patch.object(lib, "find_games", return_value=found_aliases), \
                 mock.patch.object(lib, "read_json", return_value=None):
                lib.main()

        with open(os.path.join(out_dir, "library.json"), encoding="utf-8") as f:
            games = json.load(f)["games"]
        assert len(games) == 1, f"expected 1 deduplicated game, got {len(games)}: {games}"
        assert games[0]["dir"] == game_canon, games[0]
        assert games[0]["id"] == lib.game_id(game_canon), games[0]


def test_stat_failure_fallback_to_realpath():
    lib = load_lib()
    with mock.patch("os.stat", side_effect=OSError("stat failed")), \
         mock.patch("os.path.realpath", side_effect=lambda p: "/storage/roms/rpgmaker/G1"):
        k1 = lib._dir_key("/roms/rpgmaker/G1")
        k2 = lib._dir_key("/storage/roms/rpgmaker/G1")
        assert k1 == k2 and k1[0] == "path", (k1, k2)

    # st_ino == 0 must also fall back to realpath rather than colliding
    zero_stat = os.stat_result((0o40755, 0, 1, 1, 0, 0, 0, 0, 0, 0))
    with mock.patch("os.stat", return_value=zero_stat), \
         mock.patch("os.path.realpath", side_effect=lambda p: p):
        assert lib._dir_key("/a") != lib._dir_key("/b")


def main():
    test_real_duplicate_roots_and_case_variants()
    test_simulated_exfat_and_symlink_alias()
    test_stat_failure_fallback_to_realpath()
    print("test_library_dedup ok")


if __name__ == "__main__":
    main()
