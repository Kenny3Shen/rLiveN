#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
android_home=${ANDROID_HOME:-}
if [[ -z "$android_home" && -n "${ANDROID_NDK_HOME:-}" ]]; then
  android_home=$(cd "$ANDROID_NDK_HOME/../.." && pwd)
fi
: "${android_home:?请先设置 ANDROID_HOME 或 ANDROID_NDK_HOME}"

android_jar=
for candidate in "$android_home"/platforms/android-*/android.jar; do
  [[ -f "$candidate" ]] && android_jar=$candidate
done
: "${android_jar:?未找到 Android SDK 平台的 android.jar}"
command -v javac >/dev/null
command -v jar >/dev/null

out=$root/build/android/qr
zxing=$out/zxing-core-3.5.3.jar
mkdir -p "$out"
if [[ ! -f "$zxing" ]]; then
  curl --fail --location --retry 3 \
    "https://repo1.maven.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar" \
    -o "$zxing.part"
  mv "$zxing.part" "$zxing"
fi
printf '%s  %s\n' 8d8064c1636fdaef7189dd9055c7d59950a8940a12f2293956446ec3c109fd82 "$zxing" | sha256sum --check

source=$root/ext/rlive-native/android/java/com/shenss/rliven/QrScannerActivity.java
jar_file=$out/qrscanner.jar
if [[ ! -f "$jar_file" || "$source" -nt "$jar_file" ]]; then
  mkdir -p "$out/classes"
  javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options \
    -classpath "$android_jar:$zxing" -d "$out/classes" "$source"
  jar --create --file "$jar_file" -C "$out/classes" com/shenss/rliven
fi
