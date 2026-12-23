#!/usr/bin/env python3
"""Bundle native svp-engine + prebuilt libmpv.2.dylib & FFmpeg dylibs from IINA Frameworks into resources/engine/ on macOS."""
import ctypes
import os
import platform
import shutil
import subprocess
import sys


def thin_or_copy(src, dst, arch):
    real_src = os.path.realpath(src)
    res = subprocess.run(["lipo", real_src, "-thin", arch, "-output", dst], capture_output=True)
    if res.returncode != 0:
        shutil.copy2(real_src, dst)
    os.chmod(dst, 0o755)


def main():
    if len(sys.argv) < 5:
        raise SystemExit("Usage: bundle_mac_engine.py <svp-engine> <frameworks-dir> <out-dir> <arm64|x86_64>")
    engine_src, frameworks_dir, out_dir, arch = sys.argv[1:5]

    os.makedirs(out_dir, exist_ok=True)
    engine_dst = os.path.join(out_dir, "svp-engine")
    shutil.copy2(engine_src, engine_dst)
    os.chmod(engine_dst, 0o755)

    # Ensure @executable_path and @loader_path are in svp-engine's rpath
    subprocess.run(["install_name_tool", "-add_rpath", "@executable_path", engine_dst], capture_output=True)
    subprocess.run(["install_name_tool", "-add_rpath", "@loader_path", engine_dst], capture_output=True)

    # Copy & thin all .dylib files from Frameworks dir (preserving symlinks)
    dylib_count = 0
    for name in sorted(os.listdir(frameworks_dir)):
        src = os.path.join(frameworks_dir, name)
        dst = os.path.join(out_dir, name)
        if name.endswith(".dylib"):
            if os.path.islink(src):
                target = os.readlink(src)
                if os.path.exists(os.path.join(frameworks_dir, target)):
                    if os.path.lexists(dst):
                        os.unlink(dst)
                    os.symlink(os.path.basename(target), dst)
                    dylib_count += 1
                    continue
            if os.path.isfile(src):
                thin_or_copy(src, dst, arch)
                # Ensure every bundled dylib can resolve sibling @rpath/*.dylib via @loader_path
                subprocess.run(["install_name_tool", "-add_rpath", "@loader_path", dst], capture_output=True)
                dylib_count += 1

    # Verify libmpv.2.dylib is present
    mpv_path = os.path.join(out_dir, "libmpv.2.dylib")
    if not os.path.exists(mpv_path):
        for name in sorted(os.listdir(out_dir)):
            if name.startswith("libmpv") and name.endswith(".dylib"):
                os.symlink(name, mpv_path)
                break
    if not os.path.exists(mpv_path):
        raise SystemExit(f"ERROR: libmpv.2.dylib not found in {frameworks_dir}")

    # Ad-hoc codesign all real Mach-O files (required on Apple Silicon after lipo/install_name_tool)
    for fn in sorted(os.listdir(out_dir)):
        fp = os.path.join(out_dir, fn)
        if os.path.isfile(fp) and not os.path.islink(fp) and (fn == "svp-engine" or fn.endswith(".dylib")):
            subprocess.check_call(["codesign", "--force", "--sign", "-", fp])

    # Self-test dlopen when host architecture matches target architecture
    host_arch = platform.machine()
    if host_arch == arch:
        print(f"Self-testing dlopen({mpv_path}) on {host_arch}...")
        lib = ctypes.CDLL(os.path.abspath(mpv_path))
        ver = lib.mpv_client_api_version()
        print(f"SUCCESS: libmpv.2.dylib loaded! mpv_client_api_version = 0x{ver:x}")

    print(f"Bundled svp-engine + {dylib_count} dylibs ({arch}) into {out_dir}")


if __name__ == "__main__":
    main()
