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
        lib.LAUNCH_DIR = os.path.join(tmp, "no_rpgmz")
        lib.ES_CFG_GLOBS = ()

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

        lib.LAUNCH_DIR = os.path.join(tmp, "no_rpgmz")
        lib.ES_CFG_GLOBS = ()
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
        lib.LAUNCH_DIR = os.path.join(tmp, "no_rpgmz")
        lib.ES_CFG_GLOBS = ()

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


def test_rpgmz_sync_gkd_and_port_isolation():
    import shutil

    def make_mv_game(game_dir, title="MV Game"):
        www = os.path.join(game_dir, "www")
        os.makedirs(os.path.join(www, "js"), exist_ok=True)
        os.makedirs(os.path.join(www, "data"), exist_ok=True)
        with open(os.path.join(game_dir, "package.json"), "w", encoding="utf-8") as f:
            f.write('{"name":"mv"}')
        with open(os.path.join(www, "index.html"), "w", encoding="utf-8") as f:
            f.write("<!doctype html>")
        with open(os.path.join(www, "js", "rpg_core.js"), "w", encoding="utf-8") as f:
            f.write("// rpg_core")
        with open(os.path.join(www, "data", "System.json"), "w", encoding="utf-8") as f:
            json.dump({"gameTitle": title, "locale": "ja_JP"}, f)

    def make_packed_game(game_dir):
        os.makedirs(game_dir, exist_ok=True)
        with open(os.path.join(game_dir, "index.html"), "w", encoding="utf-8") as f:
            f.write("<!doctype html>")
        with open(os.path.join(game_dir, "Game.exe"), "wb") as f:
            f.truncate(21 * 1024 * 1024)

    with tempfile.TemporaryDirectory() as tmp:
        roms = os.path.join(tmp, "roms")
        rm = os.path.join(roms, "rpgmaker")
        mz_dir = os.path.join(rm, "AlphaMZ")
        mv_dir = os.path.join(rm, "BetaMV")
        pk_dir = os.path.join(rm, "PackedOne")
        make_mz_game(mz_dir, "Alpha MZ Title")
        make_mv_game(mv_dir, "Beta MV Title")
        make_packed_game(pk_dir)

        es_cfg = os.path.join(tmp, "es_systems.cfg")
        with open(es_cfg, "w", encoding="utf-8") as f:
            f.write("<systemList><system><name>rpgmz</name></system></systemList>\n")

        rz_dir = os.path.join(tmp, "rz")
        os.makedirs(rz_dir, exist_ok=True)
        out_dir = os.path.join(tmp, "out")
        launch_dir = os.path.join(tmp, "rpgmz_out")

        # 1. Port default mode (no .handheld-hotkeys, env unset): zero creation, zero writes, zero ES reload
        lib = load_lib()
        lib.RZ = rz_dir
        lib.OUT = out_dir
        lib.LAUNCH_DIR = os.path.join(tmp, "no_rpgmz")
        lib.ES_CFG_GLOBS = ()
        lib.LAUNCH_DIR = launch_dir
        lib.ES_CFG_GLOBS = (es_cfg,)
        lib.ROOTS = [("rpgmaker", rm)]
        clean_env = {k: v for k, v in os.environ.items() if k != "POCKETMZ_HANDHELD_HOTKEYS"}
        with mock.patch.dict(os.environ, clean_env, clear=True), \
             mock.patch.object(lib, "_reload_es") as m_reload:
            lib.main()
            assert m_reload.call_count == 0
        assert not os.path.exists(launch_dir), "Port mode must not create launch_dir"

        # 2. GKD handheld mode (.handheld-hotkeys + ES <name>rpgmz</name>): generate MV/MZ, skip packed, clean stale
        with open(os.path.join(rz_dir, ".handheld-hotkeys"), "w", encoding="utf-8") as f:
            f.write("")
        os.makedirs(launch_dir, exist_ok=True)
        stale_file = os.path.join(launch_dir, "DeletedGame.rpgmz")
        with open(stale_file, "w", encoding="utf-8") as f:
            f.write("dir=/nonexistent/deleted/game\nid=dead0001\n")

        with mock.patch.dict(os.environ, clean_env, clear=True), \
             mock.patch.object(lib, "_reload_es") as m_reload:
            lib.main()
            assert m_reload.call_count == 1, f"expected 1 ES reload, got {m_reload.call_count}"

        assert not os.path.exists(stale_file), "stale .rpgmz should be removed"
        files = sorted(fn for fn in os.listdir(launch_dir) if fn.endswith(".rpgmz"))
        assert files == ["Alpha MZ Title.rpgmz", "Beta MV Title.rpgmz"], f"unexpected files: {files}"
        for fn, expected_dir in [("Alpha MZ Title.rpgmz", mz_dir), ("Beta MV Title.rpgmz", mv_dir)]:
            raw = open(os.path.join(launch_dir, fn), "rb").read()
            assert b"\r\n" not in raw, f"CRLF in {fn}"
            canon = lib._canonical_root(expected_dir)
            d_parsed, id_parsed = lib._parse_rpgmz(os.path.join(launch_dir, fn))
            assert d_parsed == canon and id_parsed == lib.game_id(canon), (fn, d_parsed, id_parsed)

        # 3. Idempotent re-scan: zero rewrites (_write_rpgmz not called) and zero ES reload
        with mock.patch.dict(os.environ, clean_env, clear=True), \
             mock.patch.object(lib, "_write_rpgmz") as m_write, \
             mock.patch.object(lib, "_reload_es") as m_reload:
            lib.main()
            assert m_write.call_count == 0, f"expected 0 rewrites, got {m_write.call_count}"
            assert m_reload.call_count == 0, f"expected 0 reloads on unchanged rescan, got {m_reload.call_count}"

        # 4. Delete one game dir and verify launcher cleanup + ES reload
        shutil.rmtree(mv_dir)
        with mock.patch.dict(os.environ, clean_env, clear=True), \
             mock.patch.object(lib, "_reload_es") as m_reload:
            lib.main()
            assert m_reload.call_count == 1
        files2 = sorted(fn for fn in os.listdir(launch_dir) if fn.endswith(".rpgmz"))
        assert files2 == ["Alpha MZ Title.rpgmz"], f"expected Beta MV cleaned up, got {files2}"


def test_fuseblk_case_variants_single_listdir():
    lib = load_lib()
    with tempfile.TemporaryDirectory() as tmp:
        sd = os.path.join(tmp, "sdcard")
        rm = os.path.join(sd, "rpgmaker")
        gdir = os.path.join(rm, "TestGame")
        os.makedirs(os.path.join(gdir, "js"), exist_ok=True)
        with open(os.path.join(gdir, "index.html"), "w", encoding="utf-8") as f:
            f.write("<html></html>")
        with open(os.path.join(gdir, "js", "rmmz_core.js"), "w", encoding="utf-8") as f:
            f.write("// mz")
        with mock.patch.dict(os.environ, {"POCKETMZ_ROMS": sd}, clear=False):
            roots = lib._detect_roots()
        assert roots == [("rpgmaker", lib._canonical_root(rm))], f"expected 1 root, got {roots}"


def test_utf8_game_id_cross_mount():
    lib = load_lib()
    # 1. Pure CJK / Japanese + spaces + version dots, across two mount prefixes
    p1 = "/storage/roms/rpgmaker/アルミオシオンの医術師 ver.1.21/アルミオシオンの医術師 ver.1.21"
    p2 = "/mnt/sdcard/rpgmaker/アルミオシオンの医術師 ver.1.21/アルミオシオンの医術師 ver.1.21"
    assert lib.game_id(p1) == "アルミオシオンの医術師 ver.1.21", lib.game_id(p1)
    assert lib.game_id(p1) == lib.game_id(p2)

    # 2. www / Game engine subdir resolves to parent folder name
    assert lib.game_id("/mnt/sdcard/rpgmaker/中文测试游戏/www") == "中文测试游戏"
    assert lib.game_id("/storage/roms/rpgmaker/Test Space/Game") == "Test Space"

    # 3. Illegal exFAT/Windows chars replaced with _, leading/trailing spaces & trailing dots stripped
    assert lib.game_id('/mnt/sdcard/rpgmaker/  My:Game*Name?.  ') == "My_Game_Name_"


def test_legacy_cache_and_library_invalidation():
    lib = load_lib()
    with tempfile.TemporaryDirectory() as tmp:
        roms = os.path.join(tmp, "storage", "roms")
        rm = os.path.join(roms, "rpgmaker")
        gdir = os.path.join(rm, "アルミオシオンの医術師 ver.1.21", "アルミオシオンの医術師 ver.1.21")
        make_mz_game(gdir, "アルミオシオンの医術師 ver1.21")

        out_dir = os.path.join(tmp, "out")
        os.makedirs(out_dir, exist_ok=True)
        # Seed legacy library.json and scan-cache.json without id_schema
        with open(os.path.join(out_dir, "library.json"), "w", encoding="utf-8") as f:
            json.dump({"generated": 1, "games": [{"id": "ver.1.21-132ecc32", "dir": gdir}]}, f)
        with open(os.path.join(out_dir, "scan-cache.json"), "w", encoding="utf-8") as f:
            json.dump({rm: {"mtime": 9999999999, "games": []}}, f)

        lib.RZ = os.path.join(tmp, "rz")
        lib.OUT = out_dir
        lib.LAUNCH_DIR = os.path.join(tmp, "no_rpgmz")
        lib.ES_CFG_GLOBS = ()
        lib.ROOTS = [("rpgmaker", rm)]
        lib.main()

        with open(os.path.join(out_dir, "library.json"), encoding="utf-8") as f:
            new_lib = json.load(f)
        assert new_lib.get("id_schema") == 2, new_lib
        assert len(new_lib["games"]) == 1, new_lib
        assert new_lib["games"][0]["id"] == "アルミオシオンの医術師 ver.1.21", new_lib["games"][0]

        with open(os.path.join(out_dir, "scan-cache.json"), encoding="utf-8") as f:
            new_cache = json.load(f)
        assert new_cache.get("id_schema") == 2 and isinstance(new_cache.get("entries"), dict), new_cache


def test_stale_rpgmz_non_es_and_schema1_dedup():
    with tempfile.TemporaryDirectory() as tmp:
        lib = load_lib()
        roms = os.path.join(tmp, "roms")
        rm = os.path.join(roms, "rpgmaker")
        gdir = os.path.join(rm, "AlphaMZ")
        make_mz_game(gdir, "Alpha MZ Title")

        launch_dir = os.path.join(tmp, "rpgmz")
        os.makedirs(launch_dir, exist_ok=True)
        # Cross-device leftover .rpgmz files with schema-1 ID and old /storage/roms path
        with open(os.path.join(launch_dir, "Alpha MZ Title.rpgmz"), "w", encoding="utf-8") as f:
            f.write("# RPG Maker MZ\ndir=/storage/roms/rpgmaker/AlphaMZ\nid=AlphaMZ-deadbeef\n")
        with open(os.path.join(launch_dir, "OrphanGame.rpgmz"), "w", encoding="utf-8") as f:
            f.write("# RPG Maker MZ\ndir=/storage/roms/rpgmaker/OrphanGame\nid=OrphanGame-12345678\n")

        out_dir = os.path.join(tmp, "out")
        rz_dir = os.path.join(tmp, "rz")
        os.makedirs(rz_dir, exist_ok=True)
        lib.RZ = rz_dir
        lib.OUT = out_dir
        lib.LAUNCH_DIR = launch_dir
        lib.ES_CFG_GLOBS = ()
        lib.ROOTS = [("rpgmaker", rm)]

        # a. Non-ES mode (_should_sync_rpgmz returns False): zero missing/duplicate entries
        with mock.patch.object(lib, "_should_sync_rpgmz", return_value=False):
            lib.main()
        with open(os.path.join(out_dir, "library.json"), encoding="utf-8") as f:
            games_a = json.load(f)["games"]
        assert len(games_a) == 1, f"non-ES mode must not surface stale .rpgmz: {games_a}"
        assert games_a[0]["id"] == "AlphaMZ" and not games_a[0].get("missing")

        # b. ES mode (sync_rpgmz_launchers active): dedup schema-1 match by title/folder, keep true orphan missing
        with mock.patch.object(lib, "sync_rpgmz_launchers", return_value=(0, 0, 0)):
            lib.main()
        with open(os.path.join(out_dir, "library.json"), encoding="utf-8") as f:
            games_b = json.load(f)["games"]
        ids_b = {g["id"]: g for g in games_b}
        assert len(games_b) == 2, f"expected 1 real + 1 true orphan in ES mode, got {games_b}"
        assert "AlphaMZ" in ids_b and "AlphaMZ-deadbeef" not in ids_b
        assert "OrphanGame-12345678" in ids_b and ids_b["OrphanGame-12345678"].get("missing") is True


def main():
    test_real_duplicate_roots_and_case_variants()
    test_simulated_exfat_and_symlink_alias()
    test_stat_failure_fallback_to_realpath()
    test_rpgmz_sync_gkd_and_port_isolation()
    test_fuseblk_case_variants_single_listdir()
    test_utf8_game_id_cross_mount()
    test_legacy_cache_and_library_invalidation()
    test_stale_rpgmz_non_es_and_schema1_dedup()
    print("test_library_dedup ok")


if __name__ == "__main__":
    main()
