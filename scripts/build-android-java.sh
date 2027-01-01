#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
source scripts/android-deps.sh
android_jar=${ANDROID_HOME:?请设置 ANDROID_HOME}/platforms/android-36/android.jar
cache=$PWD/build/android
out=$cache/media3
zxing=$cache/qr/zxing-core-3.5.3.jar
mkdir -p "$out" "$cache/qr"
fetch "$zxing" https://repo1.maven.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar 8d8064c1636fdaef7189dd9055c7d59950a8940a12f2293956446ec3c109fd82

version=1.11.2
androidx=https://dl.google.com/dl/android/maven2/androidx
guava=https://repo.maven.apache.org/maven2/com/google/guava
archives=()
dependency() {
  local url=$1 archive="$out/${1##*/}"
  fetch "$archive" "$url" "$2"
  archives+=("$archive")
}
media3() {
  local name=media3-$1
  dependency "$androidx/media3/$name/$version/$name-$version.aar" "$2"
}
media3 common 0a0a63a7b8a04373dcec765d9172c3b5013f3945ffe5dc98192bbadc4f9f6d8e
media3 container 930fca2f018f06f1d08c12599f8c97f31eddbd728edee5de06eb53a882f8fc54
media3 decoder c3bcd704959026e0d644b0260f9e682a2e26e7357c2cf82d990bcb323f800d49
media3 database 520e6f814e42a7d428db187ac073b453c0fcba0f4f5f4edd1cf33fafd2cfb740
media3 datasource 490fd23c7562a6a1183d63bf854b291ae3a77dce5a151450aa1937148c80c60b
media3 extractor 6b2d58d23a0c53425249d8b7c945600019d61a8b404c8fb8cd9ca860c5738508
media3 exoplayer 80f9c174ffd0fbdda8aa0078cd48c756a1954ec11b289a1e6fac41f6d02c8f17
media3 exoplayer-hls bd7aeac8dc60b3ee926eddbe05e29f27dc53c81514cae3271b2edab693f34262
dependency "$guava/guava/33.3.1-android/guava-33.3.1-android.jar" 2c3e41d1b380f2044d257947a3aa82dabf3ae4b978622745254aa18b6cf89ab0
dependency "$guava/failureaccess/1.0.2/failureaccess-1.0.2.jar" 8a8f81cf9b359e3f6dfa691a1e776985c061ef2f223c9b2c80753e1b458e8064
dependency "$androidx/concurrent/concurrent-futures/1.2.0/concurrent-futures-1.2.0.jar" 4810315a798690b5d3bb40c92bcd41c045fd2c36bbfc50b27cbac3d6a0eda190
dependency "$androidx/exifinterface/exifinterface/1.3.6/exifinterface-1.3.6.aar" 1804105e9e05fdd8f760413bad5de498c381aa329f4f9d94c851bc891ac654c6

media3_jar=$out/media3.jar
scripts=(scripts/build-android-java.sh scripts/android-deps.sh)
media3_key=$(sha256sum "${scripts[@]}")
if [[ ! -s "$media3_jar" || ! -f "$out/key" || $(<"$out/key") != "$media3_key" ]]; then
  rm -rf "$out/classes"
  mkdir -p "$out/classes"
  for archive in "${archives[@]}"; do
    if [[ $archive == *.aar ]]; then
      unzip -p "$archive" classes.jar > "${archive%.aar}.jar"
      archive="${archive%.aar}.jar"
    fi
    (cd "$out/classes" && jar xf "$archive")
  done
  jar --create --file "$media3_jar.part" -C "$out/classes" .
  mv "$media3_jar.part" "$media3_jar"
  printf '%s\n' "$media3_key" > "$out/key"
fi

sources=(ext/rlive-native/android/java/com/shenss/rliven/*.java)
java_key=$(sha256sum "${scripts[@]}" "$android_jar" "${sources[@]}")
if [[ ! -s "$cache/rlive-native.jar" || ! -f "$cache/java.key" || $(<"$cache/java.key") != "$java_key" ]]; then
  rm -rf "$cache/classes"
  mkdir -p "$cache/classes"
  javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options \
    -classpath "$android_jar:$media3_jar:$zxing" -d "$cache/classes" "${sources[@]}"
  jar --create --file "$cache/rlive-native.jar.part" -C "$cache/classes" .
  mv "$cache/rlive-native.jar.part" "$cache/rlive-native.jar"
  printf '%s\n' "$java_key" > "$cache/java.key"
fi
