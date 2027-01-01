"""比较发行标签，检查宿主版本并决定是否额外构建 OTA。"""

import json
import re
import subprocess
import sys
import tomllib


def git(*args):
    return subprocess.check_output(["git", *args], text=True).rstrip("\n")


def read_json(tag, path):
    return json.loads(git("show", f"refs/tags/{tag}:{path}"))


def native_version(tag):
    packages = read_json(tag, "nsh.lock")["packages"]
    versions = [item["version"] for item in packages if item["name"] == "rlive-native"]
    if len(versions) != 1 or not re.fullmatch(r"\d+\.\d+\.\d+", versions[0]):
        sys.exit(f"{tag} 的 nsh.lock 缺少唯一的 rlive-native 正式版本")
    return tuple(map(int, versions[0].split(".")))


def native_change(path):
    if path.startswith(("crates/", "ext/")):
        return not path.endswith(".md") and "/tests/" not in path and "/examples/" not in path
    return path.startswith(".cargo/") or path in {
        "Cargo.toml", "Cargo.lock", "nsh.lock", "scripts/nsh-windows.ps1",
        "scripts/prepare-android.sh", "scripts/prepare-windows-ffmpeg.ps1",
        "scripts/prepare-windows-mpv.ps1",
        "scripts/android-deps.sh", "scripts/build-android-java.sh",
        "scripts/build-android-media3.sh", "scripts/build-android-qr-scanner.sh",
    }


def ui_change(path):
    if path in {"App.tsx", "theme.json"}:
        return True
    if path.startswith("src/") and path.endswith((".ts", ".tsx")):
        return True
    if path == "assets/rlive.png" or path.startswith("assets/android/"):
        return False
    return path.startswith(("src/", "assets/")) and path.endswith(
        (".svg", ".png", ".webp", ".jpg", ".jpeg", ".woff2", ".woff", ".ttf", ".otf")
    )


def decide(tag, previous):
    current = read_json(tag, "nsh.json")
    if tag != f"v{current['version']}":
        sys.exit("发行标签须与 nsh.json 的 version 一致")
    native = native_version(tag)
    version = ".".join(map(str, native))
    manifest = tomllib.loads(git("show", f"refs/tags/{tag}:ext/rlive-native/Cargo.toml"))
    lock = tomllib.loads(git("show", f"refs/tags/{tag}:ext/rlive-native/Cargo.lock"))
    locked = [item["version"] for item in lock["package"] if item["name"] == "rlive-native"]
    if manifest["package"]["version"] != version or locked != [version]:
        sys.exit("rlive-native 版本与锁文件不一致，请运行 nsh update rlive-native 和 nsh check")

    tags = git("tag", "--merged", f"refs/tags/{tag}", "--sort=-version:refname").splitlines()
    ancestors = [name for name in tags if name != tag and re.fullmatch(r"v\d+\.\d+\.\d+", name)]
    if not ancestors:
        return False, "没有可比较的历史标签"
    base = previous if previous in ancestors else ancestors[0]
    before = read_json(base, "nsh.json")
    if current["build"] <= before["build"]:
        sys.exit(f"build 必须大于 {base} 的 {before['build']}")
    paths = git("diff", "--no-renames", "--name-only", "-z", f"refs/tags/{base}", f"refs/tags/{tag}", "--")
    changed = set(paths.split("\0")) - {""}
    settings = current.keys() ^ before.keys()
    settings.update(key for key in current.keys() & before.keys() if current[key] != before[key])
    settings -= {"version", "build"}
    host_changed = any(native_change(path) for path in changed) or bool(
        settings & {"capabilities", "dependencies", "rust", "root", "android", "windows"}
    )
    old_native = native_version(base)
    if native < old_native or (host_changed and native == old_native):
        sys.exit(f"相对 {base} 的原生变更必须递增 rlive-native 版本并运行 nsh update rlive-native")

    if base != previous:
        return False, "无法确认上一正式版，仅使用历史标签校验宿主版本"
    if native != old_native:
        return False, "原生扩展版本已变更"
    if settings:
        return False, "nsh.json 存在版本号以外的配置变更"
    payload = changed - {"nsh.json", "CHANGES.md", "README.md", "DESIGN.md", "BUILD.md", "App.test.tsx"}
    payload = {path for path in payload if not path.startswith("docs/") and not path.endswith((".test.ts", ".test.tsx"))}
    if not payload:
        return False, "没有界面代码或资源变更"
    for path in sorted(payload):
        if not ui_change(path):
            return False, f"包含非界面变更：{path}"
    return True, f"相对 {base} 仅有界面代码和资源变更"


if __name__ == "__main__":
    enabled, reason = decide(*sys.argv[1:])
    print(f"{'整包和 OTA' if enabled else '仅整包'}：{reason}", file=sys.stderr)
    print(f"ota={str(enabled).lower()}")
