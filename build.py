#!/usr/bin/env python3
"""Build the 2D-POSTSTATS pak: stage, compile with the CSDK under wine, pack.

    CSDK=/path/to/Reduced_CSDK_12 python3 build.py [--dry-run]

Three steps, the same ones Valve's own build does:

  1. this repo's panorama/ is copied into <CSDK>/content/citadel_addons/2d_poststats/
  2. resourcecompiler.exe compiles it in place into <CSDK>/game/citadel_addons/2d_poststats/
  3. CSDKCfgVPK.exe packs that tree into build/2DPOSTSTATS-built_dir.vpk

Compilation is skipped on mtime, never on existence: an edited file rebuilds, an unchanged one does not. Compiled output
whose source has gone is deleted before packing, so a rename cannot ship two copies of a panel.

The CSDK path is required and comes from the environment (or --csdk). Nothing about a machine is assumed.
"""

import os
import shutil
import subprocess
import sys

MOD = os.path.dirname(os.path.abspath(__file__))
NAME = "2d_poststats"
OUT_VPK = os.path.join(MOD, "build", "2DPOSTSTATS-built_dir.vpk")
# The seam build: everything but the post-game page. Its job is to sit at a LOWER pak number than the mod that owns
# that page and override the two script paths it includes, so this mod's code runs inside someone else's page while
# still living in this mod's pak. Shipping the page here too would make this pak own the page and take the screen.
OUT_SEAM = os.path.join(MOD, "build", "2DPOSTSTATS-seam_dir.vpk")
SEAM_DROP = ("panorama/layout/post_game/citadel_db_page_post_game_new.xml",)
STAGED_DIRS = ("panorama",)

COMPILE = {
    ".xml": ".vxml_c", ".css": ".vcss_c", ".js": ".vjs_c", ".vts": ".vts_c",
    ".vsndevts": ".vsndevts_c", ".wav": ".vsnd_c", ".vtex": ".vtex_c",
    ".vdata": ".vdata_c", ".vsvg": ".vsvg_c", ".svg": ".vsvg_c",
    ".vpcf": ".vpcf_c", ".vmdl": ".vmdl_c", ".vmat": ".vmat_c",
}
DIRECT = {".ttf", ".vts_c"} | set(COMPILE.values())
# A bare bitmap needs a .vtex descriptor before it can be compiled; this pak ships none, and says so rather than
# letting the compiler's auto-descriptor turn a small PNG into a megabyte of pak.
NEEDS_DESCRIPTOR = {".png", ".tga", ".jpg"}


def argval(flag):
    if flag in sys.argv:
        i = sys.argv.index(flag)
        if i + 1 < len(sys.argv):
            return sys.argv[i + 1]
    return None


def cdk():
    root = argval("--csdk") or os.environ.get("CSDK") or ""
    if not root or not os.path.isdir(root):
        raise SystemExit("set CSDK=/path/to/Reduced_CSDK_12 (or pass --csdk), got: %r" % (root,))
    return os.path.abspath(root)


def zpath(p):
    return "Z:" + p.replace("/", "\\")


def run(args, cwd, prefix):
    env = dict(os.environ, WINEPREFIX=prefix, WINEDEBUG="-all")
    return subprocess.run(args, cwd=cwd, env=env, capture_output=True, text=True)


def sources():
    files = []
    for d in STAGED_DIRS:
        src = os.path.join(MOD, d)
        for root, _dirs, names in os.walk(src):
            for name in names:
                files.append(os.path.join(root, name))
    return sorted(files)


def stage(stage_dir, drop=()):
    if os.path.isdir(stage_dir):
        shutil.rmtree(stage_dir)
    for d in STAGED_DIRS:
        shutil.copytree(os.path.join(MOD, d), os.path.join(stage_dir, d))
    for rel in drop:
        victim = os.path.join(stage_dir, rel)
        if os.path.exists(victim):
            os.remove(victim)
            print("seam build: left out " + rel, flush=True)
    bad = [p for p in sources() if os.path.splitext(p)[1].lower() in NEEDS_DESCRIPTOR]
    if bad:
        raise SystemExit("these need a .vtex descriptor this script does not write: "
                         + ", ".join(os.path.relpath(p, MOD) for p in bad))
    print("staged: %d files" % len(sources()), flush=True)


def host_matches_page():
    """Refuse to pack when the two copies of our panels have drifted apart.

    The five panels are declared twice on purpose, because the two builds that need them are different builds:
    `layout/post_game/citadel_db_page_post_game_new.xml` is the page this mod owns when it is installed alone, and
    `layout/post_game/2d_host.xml` is what QOLLOCK's page mounts at run time when the two mods are installed together.
    A panel added to one and not the other is invisible until someone opens a game and finds a button missing — the
    exact failure this project has already paid for once with a script include that named a file the pak never carried.

    So the comparison is mechanical and it happens here, before anything is compiled: both blocks, between the same
    two markers, compared line by line with indentation and blank lines ignored (the host nests them one level deeper).
    """
    page = os.path.join(MOD, "panorama/layout/post_game/citadel_db_page_post_game_new.xml")
    host = os.path.join(MOD, "panorama/layout/post_game/2d_host.xml")
    open_mark, close_mark = "<!-- ==== 2D-POSTSTATS ==== -->", "<!-- ==== /2D-POSTSTATS ==== -->"

    def panels(path):
        text = open(path, encoding="utf-8").read()
        start = text.find(open_mark)
        end = text.find(close_mark, start + 1)
        if start < 0 or end < 0:
            raise SystemExit("no %s ... %s block in %s" % (open_mark, close_mark, os.path.relpath(path, MOD)))
        return [line.strip() for line in text[start:end].splitlines() if line.strip()]

    mine, mounted = panels(page), panels(host)
    if mine != mounted:
        only_page = [line for line in mine if line not in mounted]
        only_host = [line for line in mounted if line not in mine]
        detail = "\n".join(["  only in the page:" ] + only_page + ["  only in the host:"] + only_host)
        raise SystemExit("the panel blocks have drifted — fix both before packing:\n" + detail)
    print("panels: the page and the mount host declare the same %d lines" % len(mine), flush=True)


def main():
    csdk = cdk()
    host_matches_page()
    seam = "--seam" in sys.argv
    stage_dir = os.path.join(csdk, "content/citadel_addons", NAME)
    out_dir = os.path.join(csdk, "game/citadel_addons", NAME)
    compiler = os.path.join(csdk, "game/bin_cs2/win64/resourcecompiler.exe")
    packer = os.path.join(csdk, "game/bin/win64/CSDKCfgVPK.exe")
    prefix = os.path.join(csdk, "wineprefix")
    if not os.path.isdir(prefix):
        prefix = os.environ.get("WINEPREFIX", os.path.expanduser("~/.wine"))

    if "--dry-run" in sys.argv:
        for p in sources():
            print("  " + os.path.relpath(p, MOD))
        print("would pack into %s" % os.path.relpath(OUT_SEAM if seam else OUT_VPK, MOD))
        return 0

    stage(stage_dir, SEAM_DROP if seam else ())

    expect = set()
    for root, _d, files in os.walk(stage_dir):
        for f in files:
            rel = os.path.relpath(os.path.join(root, f), stage_dir)
            ext = os.path.splitext(f)[1].lower()
            if ext in COMPILE:
                expect.add(os.path.splitext(os.path.join(out_dir, rel))[0] + COMPILE[ext])
            elif ext in DIRECT:
                expect.add(os.path.join(out_dir, rel))
    for root, _d, files in os.walk(out_dir):
        for f in files:
            path = os.path.join(root, f)
            if path not in expect:
                os.remove(path)
                print("pruned: " + os.path.relpath(path, out_dir), flush=True)

    todo = []
    for root, _d, files in os.walk(stage_dir):
        for f in files:
            path = os.path.join(root, f)
            ext = os.path.splitext(f)[1].lower()
            if ext in COMPILE:
                out = os.path.splitext(os.path.join(out_dir, os.path.relpath(path, stage_dir)))[0] + COMPILE[ext]
                if os.path.exists(out) and os.path.getmtime(out) >= os.path.getmtime(path):
                    continue
                todo.append(path)
    print("to compile: %d" % len(todo), flush=True)

    failed = 0
    for i in range(0, len(todo), 40):
        batch = todo[i:i + 40]
        cmd = ["wine", compiler]
        for path in batch:
            cmd += ["-i", zpath(path)]
        cmd.append("-nop4")
        r = run(cmd, os.path.dirname(compiler), prefix)
        ok = r.returncode == 0 and "0 failed" in (r.stdout or "")
        failed += 0 if ok else 1
        print("batch %d: %s" % (i // 40 + 1, "OK" if ok else "FAILED"), flush=True)
        if not ok:
            print((r.stdout or "")[-2000:] + (r.stderr or "")[-2000:])
    if failed:
        raise SystemExit("compilation failed; not packing")

    out_vpk = OUT_SEAM if seam else OUT_VPK
    os.makedirs(os.path.dirname(out_vpk), exist_ok=True)
    if os.path.exists(out_vpk):
        os.remove(out_vpk)
    r = run(["wine", packer, zpath(out_dir), zpath(out_vpk)], os.path.dirname(packer), prefix)
    if r.returncode != 0:
        print((r.stdout or "")[-2000:] + (r.stderr or "")[-2000:])
        raise SystemExit("packer failed")
    entries = []
    for root, _d, files in os.walk(out_dir):
        for f in files:
            entries.append(os.path.relpath(os.path.join(root, f), out_dir).replace(os.sep, "/"))
    print("entries:")
    for e in sorted(entries):
        print("  " + e)
    print("vpk: %s (%d bytes)" % (os.path.relpath(out_vpk, MOD), os.path.getsize(out_vpk)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
