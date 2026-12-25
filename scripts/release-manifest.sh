#!/usr/bin/env bash
set -euo pipefail

: "${TAG:?缺少发行标签}"
: "${REPO:?缺少仓库名称}"
: "${RUNNER_TEMP:?缺少 RUNNER_TEMP}"
: "${UPDATE_KEY:?缺少 NSH_UPDATE_KEY}"

shopt -s nullglob
windows=(windows/*-windows-x86_64.zip)
android=(android/*-android-*.apk)
if (( ${#windows[@]} != 1 || ${#android[@]} == 0 )) || [[ ! -s android/rLiveN.apk ]]; then
  echo '缺少 Windows 更新 ZIP 或 Android 安装包。' >&2
  exit 1
fi

work=$(mktemp -d "$RUNNER_TEMP/release-manifest.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
(umask 077; printf '%s\n' "$UPDATE_KEY" > "$work/update.secret")
unset UPDATE_KEY
base_url="https://github.com/$REPO/releases/download/$TAG"
previous_windows=()
previous_packages=()
for archive in previous/*-windows-x86_64.zip; do
  previous_windows+=(--previous "$archive")
done
for package in previous/*.nshpkg; do
  previous_packages+=(--previous-package "$package")
done

generate() {
  output=$(mktemp -d "$work/manifest.XXXXXX") || exit 1
  nsh update-manifest "${windows[@]}" "${android[@]}" "$@" \
    --link "android=$base_url/rLiveN.apk" --notes CHANGES.md \
    --key "$work/update.secret" --base-url "$base_url" -o "$output" &&
    [[ -s "$output/latest.json" && -s "$output/latest.json.sig" ]]
}

with_windows_patch() {
  if (( ${#previous_windows[@]} )); then
    generate "${previous_windows[@]}" "$@" && return 0
    echo '::warning::带 Windows 增量的清单生成失败，重试全量。'
  fi
  generate "$@"
}

with_ota() {
  if (( ${#previous_packages[@]} )); then
    generate --package "$OTA_PACKAGE" "${previous_packages[@]}" "${previous_windows[@]}" && return 0
    echo '::warning::带 OTA 增量的清单生成失败，跳过 OTA 增量。'
  fi
  with_windows_patch --package "$OTA_PACKAGE"
}

valid_ota() {
  jq -e --slurpfile app nsh.json --slurpfile lock nsh.lock '
    .package.version == $app[0].version and .package.build == $app[0].build and
    (.package.requires["rlive-native"] |
      .version == ($lock[0].packages[] | select(.name == "rlive-native").version) and (.optional | not))
  ' "$output/latest.json" >/dev/null
}

if [[ -f "${OTA_PACKAGE:-}" ]] && with_ota && valid_ota; then
  cp -- "$OTA_PACKAGE" "$output/"
else
  if [[ -n "${OTA_PACKAGE:-}" ]]; then
    echo '::warning::OTA 包缺失、生成失败或依赖不匹配，改发整包。'
  fi
  with_windows_patch
  jq -e '.package == null' "$output/latest.json" >/dev/null
fi
mkdir dist
cp -- "$output/latest.json" "$output/latest.json.sig" "$output"/*.patch "$output"/*.nshpatch "$output"/*.nshpkg dist/
