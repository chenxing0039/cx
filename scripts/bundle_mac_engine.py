#!/usr/bin/env python3
"""Bundle native svp-engine + libmpv.2.dylib and all non-system dylibs into resources/engine/ on macOS."""
import os
import shutil
import subprocess
import sys
from collections import deque


def run_out(cmd):
    return subprocess.check_output(cmd, text=True)


def get_deps(binary_path):
    out = run_out(["otool", "-L", binary_path])
    deps = []
    for line in out.splitlines()[1:]:
        line = line.strip()
        if not line:
            continue
        dep = line.split(" (compatibility")[0].strip()
        deps.append(dep)
    return deps


def is_system_lib(p):
    return (
        p.startswith("/System/")
        or p.startswith("/usr/lib/")
        or p.startswith("@executable_path/")
        or p.startswith("@loader_path/")
    )


def resolve_rpath(dep, brew_prefix):
    if dep.startswith("@rpath/"):
        base = dep[len("@rpath/"):]
        for sub in ("lib", "opt/mpv/lib"):
            cand = os.path.join(brew_prefix, sub, base)
            if os.path.exists(cand):
                return os.path.realpath(cand)
        return None
    if os.path.exists(dep):
        return os.path.realpath(dep)
    return None


def main():
    engine_src = sys.argv[1]
    out_dir = sys.argv[2]
    brew_prefix = run_out(["brew", "--prefix"]).strip()
    mpv_dylib = os.path.join(brew_prefix, "lib", "libmpv.2.dylib")
    if not os.path.exists(mpv_dylib):
        mpv_dylib = os.path.join(brew_prefix, "opt", "mpv", "lib", "libmpv.2.dylib")
    if not os.path.exists(mpv_dylib):
        raise SystemExit(f"ERROR: libmpv.2.dylib not found under {brew_prefix}")

    os.makedirs(out_dir, exist_ok=True)
    engine_dst = os.path.join(out_dir, "svp-engine")
    shutil.copy2(engine_src, engine_dst)
    os.chmod(engine_dst, 0o755)

    mpv_dst = os.path.join(out_dir, "libmpv.2.dylib")
    shutil.copy2(os.path.realpath(mpv_dylib), mpv_dst)
    os.chmod(mpv_dst, 0o755)

    queue = deque([engine_dst, mpv_dst])
    processed = set()

    while queue:
        cur = queue.popleft()
        if cur in processed:
            continue
        processed.add(cur)

        base_cur = os.path.basename(cur)
        if base_cur.endswith(".dylib"):
            subprocess.call(["install_name_tool", "-id", f"@loader_path/{base_cur}", cur])

        for dep in get_deps(cur):
            if is_system_lib(dep):
                continue
            real_dep = resolve_rpath(dep, brew_prefix)
            if not real_dep or not os.path.exists(real_dep):
                print(f"WARN: could not resolve {dep} referenced by {base_cur}")
                continue
            dep_name = os.path.basename(dep) if not dep.startswith("@rpath/") else os.path.basename(real_dep)
            dst_dep = os.path.join(out_dir, dep_name)
            if not os.path.exists(dst_dep):
                shutil.copy2(real_dep, dst_dep)
                os.chmod(dst_dep, 0o755)
                queue.append(dst_dep)
            subprocess.call(["install_name_tool", "-change", dep, f"@loader_path/{dep_name}", cur])

    # Ad-hoc codesign all bundled Mach-O files (required on Apple Silicon)
    for fn in sorted(os.listdir(out_dir)):
        fp = os.path.join(out_dir, fn)
        if os.path.isfile(fp) and (fn == "svp-engine" or fn.endswith(".dylib")):
            subprocess.check_call(["codesign", "--force", "--sign", "-", fp])

    print(f"Bundled {len(os.listdir(out_dir))} files into {out_dir}")


if __name__ == "__main__":
    main()
