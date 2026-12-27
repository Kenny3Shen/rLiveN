#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
out=$root/build/android/media3
version=1.7.1
repo=https://dl.google.com/dl/android/maven2/androidx/media3
mkdir -p "$out/classes"
rm -rf "$out/classes"
mkdir -p "$out/classes"
for artifact in media3-common media3-container media3-decoder media3-database media3-datasource media3-extractor media3-exoplayer media3-exoplayer-hls; do
  archive="$out/$artifact.aar"
  if [[ ! -s $archive ]]; then
    curl --fail --location --retry 3 "$repo/$artifact/$version/$artifact-$version.aar" -o "$archive.part"
    mv "$archive.part" "$archive"
  fi
  case "$artifact" in
    media3-common) expected=f91f4b4f34feb42bcb4d42889e3b4777bfc530b9714ec815d40bac60fe6550dc ;;
    media3-container) expected=314cc96ea65e7e6fee624e0afc9eafc5a0b9df1a7dc4685bb86fb11e29d26753 ;;
    media3-decoder) expected=4d85f84f6d23cdb50fd40f0d363195ccc3c636dc2432d3535132e446639adde0 ;;
    media3-database) expected=c830254f4e6fd5a8dfa40c764b8fc5b02f1e67400ab23a4c0f4f03e23924d90b ;;
    media3-datasource) expected=bbde38dd88eae3217a689530f30fec22857910701793517b4a37e82280281e9b ;;
    media3-extractor) expected=2c9fc71a8b4bea13caef841034e8ddbd3911dbedf10ea433f42d327626c52ee4 ;;
    media3-exoplayer) expected=9bf86b17207e3ca63691e0c8dd15958d53363915ca700e3e9caf7e3ec0617c69 ;;
    media3-exoplayer-hls) expected=47faf5fce71cd5548f39f6e430826d1adf6cc9a640c45fec4422536d7af88719 ;;
  esac
  printf '%s  %s\n' "$expected" "$archive" | sha256sum --check
  unzip -p "$archive" classes.jar > "$out/$artifact.jar"
  (cd "$out/classes" && jar xf "$out/$artifact.jar")
done
fetch_jar() {
  local name=$1 url=$2 expected=$3
  local archive="$out/$name.jar"
  if [[ ! -s $archive ]]; then
    curl --fail --location --retry 3 "$url" -o "$archive.part"
    mv "$archive.part" "$archive"
  fi
  printf '%s  %s\n' "$expected" "$archive" | sha256sum --check
  (cd "$out/classes" && jar xf "$archive")
}
fetch_jar guava https://repo.maven.apache.org/maven2/com/google/guava/guava/33.3.1-android/guava-33.3.1-android.jar 2c3e41d1b380f2044d257947a3aa82dabf3ae4b978622745254aa18b6cf89ab0
fetch_jar collection https://dl.google.com/dl/android/maven2/androidx/collection/collection/1.2.0/collection-1.2.0.jar 16d77e8c443fa55fe9a6074d00445d520ca5c9f913cefdbf4828356255214e42
fetch_jar annotation https://dl.google.com/dl/android/maven2/androidx/annotation/annotation/1.6.0/annotation-1.6.0.jar fbc64f5c44a7added8b6eab517cf7d70555e25153bf5d44a6ed9b0e5312f7de9
fetch_jar listenablefuture https://repo.maven.apache.org/maven2/com/google/guava/listenablefuture/9999.0-empty-to-avoid-conflict-with-guava/listenablefuture-9999.0-empty-to-avoid-conflict-with-guava.jar b372a037d4230aa57fbeffdef30fd6123f9c0c2db85d0aced00c91b974f33f99
javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options \
  -classpath "${ANDROID_HOME:?请设置 ANDROID_HOME}/platforms/android-36/android.jar:$out/classes" \
  -d "$out/classes" "$root/ext/rlive-native/android/java/com/shenss/rliven/Media3Video.java"
jar --create --file "$out/media3.jar" -C "$out/classes" .
