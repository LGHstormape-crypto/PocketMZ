"""Windows extended-length path helper (CV-6)."""

import os


def win_long_path(p):
    """Return Windows \\\\?\\ extended-length path on NT (idempotent); unchanged elsewhere."""
    s = os.fspath(p)
    if os.name != "nt" or not s:
        return s
    if s.startswith("\\\\?\\") or s.startswith("\\\\.\\"):
        return s
    abs_p = os.path.abspath(s)
    if abs_p.startswith("\\\\"):
        return "\\\\?\\UNC\\" + abs_p[2:]
    return "\\\\?\\" + abs_p
