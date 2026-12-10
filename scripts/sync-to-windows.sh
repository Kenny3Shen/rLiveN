#!/usr/bin/env bash
set -euo pipefail

source_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
destination_root="/mnt/d/dev/rLiveN"
if ! mountpoint -q /mnt/d || [[ "$(realpath -m -- "$destination_root")" != "$destination_root" ]]; then
  printf '找不到安全的 Windows 镜像目录：%s\n' "$destination_root" >&2
  exit 1
fi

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
rsync -rt --from0 --files-from="$file_list" -- "$source_root/" "$destination_root/"
printf '已同步：%s → %s\n' "$source_root" "$destination_root"
