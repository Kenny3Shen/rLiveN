#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
serial=${ANDROID_SERIAL:-$(adb get-serialno)}
abi=$(adb -s "$serial" shell getprop ro.product.cpu.abi | tr -d '\r')
source scripts/prepare-android.sh "$abi"
exec nsh run --target android --device "$serial" "$@"
