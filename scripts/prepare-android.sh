#!/usr/bin/env bash
set -euo pipefail
: "${ANDROID_NDK_HOME:?请设置 ANDROID_NDK_HOME}"
: "${1:?请指定 Android ABI}"
source scripts/android-deps.sh
toolchain=$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64
cache=$PWD/build/android
jobs=${CARGO_BUILD_JOBS:-6}
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_BUILD_JOBS="$jobs"

bash scripts/build-android-java.sh
ssl=openssl-src-300.6.1+3.6.3.crate
fetch "$cache/$ssl" "https://static.crates.io/crates/openssl-src/$ssl" 46eb8fb9fb3b61ce1c0f8a026c4c1a0714d3a9e138e7fbde78753ce2babc3846
fetch "$cache/ffmpeg-9.0.2.tar.xz" https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz 8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e

for abi in "$@"; do
  case "$abi" in
    x86_64) arch=x86_64; ssl_target=android-x86_64 ;;
    arm64-v8a) arch=aarch64; ssl_target=android-arm64 ;;
    *) echo "不支持的 Android ABI $abi" >&2; exit 1 ;;
  esac
  target=${arch}-linux-android
  key=${target//-/_}
  prefix=$cache/$abi/sdk
  mkdir -p "$prefix"
  if [[ ! -f "$prefix/ready" || "${BASH_SOURCE[0]}" -nt "$prefix/ready" ]]; then
    (
      cd "$cache"
      export PATH="$toolchain/bin:$PATH" ANDROID_NDK_ROOT="$ANDROID_NDK_HOME"
      cd "$abi"
      if [[ ! -f "$prefix/lib/libssl.a" ]]; then
        tar -xf "../$ssl" --strip-components=1
        (
        cd openssl
        ./Configure "$ssl_target" -D__ANDROID_API__=26 no-shared no-tests no-apps no-module --prefix="$prefix" --libdir=lib
        make -j"$jobs" build_libs
        make install_dev
        )
      fi
      tar -xf ../ffmpeg-9.0.2.tar.xz
      cd ffmpeg-9.0.2
      PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig" ./configure --prefix="$prefix" \
        --target-os=android --enable-cross-compile --arch="$arch" --cc="${target}26-clang" \
        --ar=llvm-ar --ranlib=llvm-ranlib --strip=llvm-strip --nm=llvm-nm --pkg-config=pkg-config \
        --enable-static --disable-shared --enable-pic --disable-autodetect --enable-openssl \
        --disable-programs --disable-doc --disable-debug --enable-small --disable-x86asm \
        --disable-avdevice --disable-avfilter --disable-swscale --disable-swresample --disable-everything \
        --enable-demuxer=flv,live_flv,hls,mpegts,mov --enable-muxer=flv,mpegts,mp4,hls \
        --enable-parser=h264,hevc,av1,aac,aac_latm,ac3,mpegaudio --enable-decoder=h264,hevc,aac,aac_latm \
        --enable-bsf=extract_extradata,aac_adtstoasc --enable-protocol=file,http,https,tls,tcp,crypto,httpproxy
      grep -q '^#define CONFIG_HTTPS_PROTOCOL 1' config_components.h
      grep -q '^#define CONFIG_HLS_MUXER 1' config_components.h
      make -j"$jobs"
      make install
      touch "$prefix/ready"
    )
  fi
  export "${key^^}_OPENSSL_DIR=$prefix" "${key^^}_OPENSSL_STATIC=1"
  export "PKG_CONFIG_LIBDIR_$key=$prefix/lib/pkgconfig" "PKG_CONFIG_ALLOW_CROSS_$key=1"
  export "BINDGEN_EXTRA_CLANG_ARGS_$key=--sysroot=$toolchain/sysroot --target=${target}26"
done
