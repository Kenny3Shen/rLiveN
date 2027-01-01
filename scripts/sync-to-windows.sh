#!/usr/bin/env bash
set -euo pipefail

source_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
destination_root="/mnt/d/dev/rLiveN"
if ! mountpoint -q /mnt/d || [[ "$(realpath -m -- "$destination_root")" != "$destination_root" ]]; then
  printf '找不到安全的 Windows 镜像目录：%s\n' "$destination_root" >&2
  exit 1
fi

remove_legacy_nsh_override() {
  local cargo_root="$destination_root/.cargo"
  local config="$cargo_root/config.toml"
  local copy="$cargo_root/rlive-nsh-0.10.0"

  [[ -f "$config" ]] || return 0
  case "$(tr -d '\r' < "$config")" in
    'paths = [".cargo/rlive-nsh-0.10.0"]') ;;
    'paths = [".nsh/nsh-platform-windows-0.12.0"]')
      rm -- "$config"
      rm -f -- "$destination_root"/.nsh/rust/.built/build---manifest-path--p-nsh-app-rlive-native-windows-host*.json
      printf '已移除旧版 NSH 视频补丁路径覆盖。\n'
      return ;;
    *) return 0 ;;
  esac

  rm -- "$config"
  if [[ -d "$copy" ]]; then
    rm -r -- "$copy"
  fi
  printf '已移除旧版 NSH 路径覆盖：%s\n' "$cargo_root"
}

file_list="$(mktemp)"
trap 'rm -f -- "$file_list"' EXIT
git -C "$source_root" ls-files --cached --others --exclude-standard -z | while IFS= read -r -d '' source_file; do
  if [[ -f "$source_root/$source_file" && ! -L "$source_root/$source_file" ]] &&
    ! git -C "$source_root" check-ignore --no-index -q -- "$source_file"; then
    printf '%s\0' "$source_file"
  fi
done > "$file_list"

if [[ ! -s "$file_list" ]]; then
  printf '没有可同步的源码：%s\n' "$source_root" >&2
  exit 1
fi

mkdir -p -- "$destination_root"
remove_legacy_nsh_override
rsync -rt --from0 --files-from="$file_list" -- "$source_root/" "$destination_root/"
pwsh.exe -NoProfile -NonInteractive -File "$(wslpath -w "$destination_root/scripts/prepare-windows-mpv.ps1")"
printf '已同步：%s → %s\n' "$source_root" "$destination_root"
