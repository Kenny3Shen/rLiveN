#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
用法：
  scripts/android-performance-compare.sh \
    --new-apk build/android/rLiveN.apk --old-apk /path/to/rLive.apk --yes

在同一台 Android 模拟器上交替测量两个 APK。每轮都先停止两个应用，再启动待测应用；
预热数据不计入结果。冷启动指进程已停止但应用数据与系统缓存保留。

必选参数：
  --new-apk PATH        rLiveN APK
  --old-apk PATH        rLive 安卓版 APK
  --yes                 确认卸载两个包并清空其模拟器内数据

可选参数：
  --serial SERIAL       adb 设备序列号；只有一台在线设备时可省略
  --dev-port PORT       rLiveN 的 NSH Debug 服务端口，自动设置 adb reverse
  --rounds N            计入统计的轮数，默认 5
  --settle-ms N         冷启动后等待稳定再采集内存和 CPU，默认 3000
  --sample-ms N         CPU 采样窗口，默认 3000
  --output DIR          输出目录，默认 build/android-perf/<UTC 时间>
  --aapt2 PATH          aapt2 路径，默认从 Android SDK build-tools 查找
  -h, --help            显示此说明

输出：
  samples.csv           逐次结果，包含启动 TotalTime、Total PSS、启动累计 CPU 和空闲采样 CPU
  metadata.txt          设备、镜像、包名、版本和采样参数
  <轮次>-<版本>.png      每次采样后的前台截图，用于检查页面是否正常加载
  summary.md            两版指标中位数及由 rLive 到 rLiveN 的相对变化

要求：仅允许模拟器；APK 的 native-code 必须与模拟器 ro.product.cpu.abilist 有交集。
不计算 APK 哈希。结果只写到输出目录，默认目录位于 Git 已忽略的 build/。
EOF
}

die() {
  printf '错误：%s\n' "$*" >&2
  exit 1
}

new_apk=""
old_apk=""
serial=""
dev_port=""
rounds=5
settle_ms=3000
sample_ms=3000
output_dir=""
aapt2=""
confirmed=false

while (($#)); do
  case "$1" in
    --new-apk) [[ $# -ge 2 ]] || die "--new-apk 缺少路径"; new_apk=$2; shift 2 ;;
    --old-apk) [[ $# -ge 2 ]] || die "--old-apk 缺少路径"; old_apk=$2; shift 2 ;;
    --serial) [[ $# -ge 2 ]] || die "--serial 缺少序列号"; serial=$2; shift 2 ;;
    --dev-port) [[ $# -ge 2 ]] || die "--dev-port 缺少端口"; dev_port=$2; shift 2 ;;
    --rounds) [[ $# -ge 2 ]] || die "--rounds 缺少数字"; rounds=$2; shift 2 ;;
    --settle-ms) [[ $# -ge 2 ]] || die "--settle-ms 缺少数字"; settle_ms=$2; shift 2 ;;
    --sample-ms) [[ $# -ge 2 ]] || die "--sample-ms 缺少数字"; sample_ms=$2; shift 2 ;;
    --output) [[ $# -ge 2 ]] || die "--output 缺少目录"; output_dir=$2; shift 2 ;;
    --aapt2) [[ $# -ge 2 ]] || die "--aapt2 缺少路径"; aapt2=$2; shift 2 ;;
    --yes) confirmed=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1（使用 --help 查看用法）" ;;
  esac
done

[[ -n "$new_apk" && -n "$old_apk" ]] || die "必须提供 --new-apk 和 --old-apk"
[[ "$rounds" =~ ^[1-9][0-9]*$ ]] || die "--rounds 必须是正整数"
[[ "$settle_ms" =~ ^[0-9]+$ ]] || die "--settle-ms 必须是非负整数"
[[ "$sample_ms" =~ ^[1-9][0-9]*$ ]] || die "--sample-ms 必须是正整数"
[[ -f "$new_apk" ]] || die "找不到新 APK：$new_apk"
[[ -f "$old_apk" ]] || die "找不到旧 APK：$old_apk"
$confirmed || die "测试会卸载两个包并清空数据，请确认后加 --yes"
command -v adb >/dev/null || die "找不到 adb"
command -v unzip >/dev/null || die "找不到 unzip"

new_apk=$(realpath -- "$new_apk")
old_apk=$(realpath -- "$old_apk")
[[ "$new_apk" != "$old_apk" ]] || die "新旧 APK 不能是同一个文件"

if [[ -z "$aapt2" ]]; then
  sdk_root=${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}
  adb_path=$(command -v adb)
  if [[ -z "$sdk_root" && "$adb_path" == */platform-tools/adb ]]; then
    sdk_root=${adb_path%/platform-tools/adb}
  fi
  if [[ -n "$sdk_root" && -d "$sdk_root/build-tools" ]]; then
    aapt2=$(find "$sdk_root/build-tools" -mindepth 2 -maxdepth 2 -type f -name aapt2 | sort -V | tail -n 1)
  fi
fi
[[ -n "$aapt2" && -x "$aapt2" ]] || die "找不到可执行的 aapt2，请通过 --aapt2 指定"

apk_package() {
  "$aapt2" dump badging "$1" | tr -d '\r' |
    sed -n "s/^package: name='\([^']*\)'.*/\1/p" | head -n 1
}

apk_version() {
  "$aapt2" dump badging "$1" | tr -d '\r' |
    sed -n "s/^package:.*versionName='\([^']*\)'.*/\1/p" | head -n 1
}

new_pkg=$(apk_package "$new_apk")
old_pkg=$(apk_package "$old_apk")
new_version=$(apk_version "$new_apk")
old_version=$(apk_version "$old_apk")
[[ -n "$new_pkg" && -n "$old_pkg" ]] || die "无法从 APK 读取包名"
[[ "$new_pkg" != "$old_pkg" ]] || die "两版 APK 使用相同包名，无法在同机保留并独立测量：$new_pkg"

apk_abis() {
  unzip -Z1 "$1" 'lib/*/*.so' 2>/dev/null | awk -F/ 'NF >= 3 {print $2}' | sort -u | paste -sd, -
}

new_abis=$(apk_abis "$new_apk")
old_abis=$(apk_abis "$old_apk")
[[ -n "$new_abis" ]] || die "$new_apk 不含原生库，无法从包内确认 ABI"
[[ -n "$old_abis" ]] || die "$old_apk 不含原生库，无法从包内确认 ABI"

mapfile -t devices < <(adb devices | awk 'NR > 1 && $2 == "device" {print $1}')
if [[ -z "$serial" ]]; then
  ((${#devices[@]} == 1)) || die "在线设备数量为 ${#devices[@]}；请用 --serial 指定一台模拟器"
  serial=${devices[0]}
fi

adb_target=(adb -s "$serial")
"${adb_target[@]}" get-state >/dev/null 2>&1 || die "设备不可用：$serial"

adb_value() {
  "${adb_target[@]}" shell getprop "$1" | tr -d '\r'
}

if [[ "$(adb_value ro.kernel.qemu)" != 1 ]]; then
  die "设备 $serial 不是 Android 模拟器；本脚本会清空数据，不接管真机"
fi

device_abis=$(adb_value ro.product.cpu.abilist)
if [[ -n "$dev_port" ]]; then
  if [[ ! "$dev_port" =~ ^[1-9][0-9]{0,4}$ ]] || ((dev_port > 65535)); then
    die "无效的 Debug 端口"
  fi
  "${adb_target[@]}" reverse "tcp:$dev_port" "tcp:$dev_port"
fi
has_abi() {
  local wanted=$1 available=$2 abi
  for abi in ${wanted//,/ }; do
    [[ ",$available," == *",$abi,"* ]] && return 0
  done
  return 1
}

has_abi "$new_abis" "$device_abis" || die "新 APK 仅含 $new_abis，而模拟器支持 $device_abis"
has_abi "$old_abis" "$device_abis" || die "旧 APK 仅含 $old_abis，而模拟器支持 $device_abis；请提供 ABI 匹配的旧版 APK"

if [[ -z "$output_dir" ]]; then
  output_dir="build/android-perf/$(date -u +%Y%m%dT%H%M%SZ)"
fi
mkdir -p -- "$output_dir"
output_dir=$(realpath -- "$output_dir")
csv="$output_dir/samples.csv"
metadata="$output_dir/metadata.txt"
summary="$output_dir/summary.md"

{
  printf 'serial=%s\n' "$serial"
  printf 'dev_port=%s\n' "$dev_port"
  printf 'model=%s\n' "$(adb_value ro.product.model)"
  printf 'device=%s\n' "$(adb_value ro.product.device)"
  printf 'android=%s\n' "$(adb_value ro.build.version.release)"
  printf 'sdk=%s\n' "$(adb_value ro.build.version.sdk)"
  printf 'image=%s\n' "$(adb_value ro.build.fingerprint)"
  printf 'device_abis=%s\n' "$device_abis"
  printf 'new_apk=%s\nnew_package=%s\nnew_version=%s\nnew_abis=%s\n' "$new_apk" "$new_pkg" "$new_version" "$new_abis"
  printf 'old_apk=%s\nold_package=%s\nold_version=%s\nold_abis=%s\n' "$old_apk" "$old_pkg" "$old_version" "$old_abis"
  printf 'rounds=%s\nsettle_ms=%s\nsample_ms=%s\n' "$rounds" "$settle_ms" "$sample_ms"
  printf 'started_utc=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
} >"$metadata"

install_apk() {
  local apk=$1 package=$2
  "${adb_target[@]}" uninstall "$package" >/dev/null 2>&1 || true
  local result
  result=$("${adb_target[@]}" install "$apk" 2>&1) || die "安装 $apk 失败：$result"
  printf '%s\n' "$result" | grep -q '^Success' || die "安装 $apk 未返回 Success：$result"
  pm_output=$("${adb_target[@]}" shell pm clear "$package" | tr -d '\r') || die "清空 $package 数据失败"
  [[ "$pm_output" == Success ]] || die "清空 $package 数据失败：$pm_output"
}

resolve_component() {
  local package=$1
  local resolved
  resolved=$("${adb_target[@]}" shell cmd package resolve-activity --brief \
    -a android.intent.action.MAIN -c android.intent.category.LAUNCHER "$package" |
    tr -d '\r' | tail -n 1)
  if [[ "$resolved" == "$package/"* && "$resolved" != *" "* ]]; then
    printf '%s\n' "$resolved"
    return
  fi
  local apk=$2
  local launch_name
  launch_name=$("$aapt2" dump badging "$apk" | tr -d '\r' | sed -n "s/^launchable-activity: name='//;s/' label=.*$//p" | head -n 1)
  [[ -n "$launch_name" ]] || die "找不到 $package 的启动 Activity：$resolved"
  printf '%s/%s\n' "$package" "$launch_name"
}

install_apk "$new_apk" "$new_pkg"
install_apk "$old_apk" "$old_pkg"
new_component=$(resolve_component "$new_pkg" "$new_apk")
old_component=$(resolve_component "$old_pkg" "$old_apk")

clk_tck=$("${adb_target[@]}" shell getconf CLK_TCK 2>/dev/null | tr -d '\r' || true)
if [[ ! "$clk_tck" =~ ^[1-9][0-9]*$ ]]; then
  clk_tck=100
fi

force_stop() {
  "${adb_target[@]}" shell am force-stop "$1" >/dev/null
}

read_process_clock() {
  local pid=$1
  "${adb_target[@]}" shell "cat /proc/uptime; cat /proc/$pid/stat" 2>/dev/null | tr -d '\r' | awk '
    NR == 1 { uptime = $1 }
    NR == 2 {
      sub(/^.*\) /, "")
      jiffies = $12 + $13
    }
    END { if (uptime != "" && jiffies != "") print uptime, jiffies }
  '
}

wait_pid() {
  local package=$1 pid=""
  for _ in {1..25}; do
    pid=$("${adb_target[@]}" shell pidof "$package" 2>/dev/null | tr -d '\r' | awk '{print $1}' || true)
    if [[ "$pid" =~ ^[0-9]+$ ]]; then
      printf '%s\n' "$pid"
      return
    fi
    sleep 0.2
  done
  return 1
}

total_pss_kb() {
  local pid=$1
  "${adb_target[@]}" shell dumpsys meminfo "$pid" | tr -d '\r' | awk '
    /TOTAL PSS:/ { value = $3 }
    /^[[:space:]]*TOTAL[[:space:]]+[0-9]/ { fallback = $2 }
    END { print value != "" ? value : fallback }
  '
}

measure() {
  local order=$1 round=$2 lane=$3 package=$4 component=$5
  force_stop "$new_pkg"
  force_stop "$old_pkg"

  local launch start_total start_wait pid pss first_clock second_clock
  local args=()
  if [[ "$lane" == new && -n "$dev_port" ]]; then
    args=(--es url "ws://127.0.0.1:$dev_port/ws")
  fi
  launch=$("${adb_target[@]}" shell am start -W -S -n "$component" "${args[@]}" 2>&1 | tr -d '\r') || {
    printf '%s\n' "$launch" >&2
    die "第 $round 轮 $lane 启动失败"
  }
  [[ "$launch" == *"Status: ok"* ]] || die "第 $round 轮 $lane 未正常启动：$launch"
  start_total=$(printf '%s\n' "$launch" | awk '/^TotalTime: / {print $2; exit}')
  start_wait=$(printf '%s\n' "$launch" | awk '/^WaitTime: / {print $2; exit}')
  [[ "$start_total" =~ ^[0-9]+$ ]] || die "第 $round 轮 $lane 缺少 TotalTime"
  [[ "$start_wait" =~ ^[0-9]+$ ]] || start_wait=0

  local launch_pid
  launch_pid=$(wait_pid "$package") || die "第 $round 轮 $lane 启动后进程不存活"
  sleep "$(awk -v ms="$settle_ms" 'BEGIN { printf "%.3f", ms / 1000 }')"
  pid=$("${adb_target[@]}" shell pidof "$package" 2>/dev/null | tr -d '\r' | awk '{print $1}' || true)
  [[ "$pid" == "$launch_pid" ]] || die "第 $round 轮 $lane 在采集前退出或重启"

  pss=$(total_pss_kb "$pid")
  [[ "$pss" =~ ^[0-9]+$ ]] || die "第 $round 轮 $lane 无法解析 Total PSS"
  first_clock=$(read_process_clock "$pid")
  sleep "$(awk -v ms="$sample_ms" 'BEGIN { printf "%.3f", ms / 1000 }')"
  second_clock=$(read_process_clock "$pid")
  [[ -n "$first_clock" && -n "$second_clock" ]] || die "第 $round 轮 $lane 无法读取进程 CPU 时间"
  "${adb_target[@]}" exec-out screencap -p >"$output_dir/$round-$lane.png"

  local cpu
  cpu=$(awk -v a="$first_clock" -v b="$second_clock" -v hz="$clk_tck" '
    BEGIN {
      split(a, first)
      split(b, second)
      elapsed = second[1] - first[1]
      delta = second[2] - first[2]
      if (elapsed <= 0 || delta < 0) exit 1
      printf "%.3f %.3f", first[2] / hz, delta / hz / elapsed * 100
    }
  ') || die "第 $round 轮 $lane 的 CPU 采样无效"
  local startup_cpu runtime_cpu
  read -r startup_cpu runtime_cpu <<<"$cpu"

  printf '%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s\n' \
    "$round" "$order" "$lane" "$package" "$start_total" "$start_wait" \
    "$pss" "$startup_cpu" "$runtime_cpu" "$settle_ms" "$sample_ms" >>"$csv"
  printf '第 %s 轮 %-3s：启动 %s ms，PSS %s kB，采样 CPU %s%%\n' \
    "$round" "$lane" "$start_total" "$pss" "$runtime_cpu"
  force_stop "$package"
}

printf 'round,order,app,package,start_total_ms,start_wait_ms,total_pss_kb,startup_cpu_s,runtime_cpu_pct,settle_ms,sample_ms\n' >"$csv"

printf '预热新版本…\n'
measure warmup 0 new "$new_pkg" "$new_component"
printf '预热旧版本…\n'
measure warmup 0 old "$old_pkg" "$old_component"

for ((round = 1; round <= rounds; round++)); do
  case $(((round - 1) % 4)) in
    0|1) order=new-old; measure "$order" "$round" new "$new_pkg" "$new_component"; measure "$order" "$round" old "$old_pkg" "$old_component" ;;
    2|3) order=old-new; measure "$order" "$round" old "$old_pkg" "$old_component"; measure "$order" "$round" new "$new_pkg" "$new_component" ;;
  esac
done

awk -F, '
  function median(app, field, count, i, j, swap, n, sorted) {
    n = count
    for (i = 1; i <= n; i++) sorted[i] = numbers[app, field, i]
    for (i = 1; i <= n; i++)
      for (j = i + 1; j <= n; j++)
        if (sorted[j] + 0 < sorted[i] + 0) {
          swap = sorted[i]; sorted[i] = sorted[j]; sorted[j] = swap
        }
    return n % 2 ? sorted[(n + 1) / 2] : (sorted[n / 2] + sorted[n / 2 + 1]) / 2
  }
  NR == 1 { next }
  $1 == 0 { next }
  {
    app = $3; round = $1
    for (field = 5; field <= 9; field++) numbers[app, field, ++count[app, field]] = $field
    seen[round, app] = 1
  }
  END {
    header[5] = "冷启动 TotalTime (ms)"; header[6] = "WaitTime (ms)"
    header[7] = "Total PSS (kB)"; header[8] = "启动至稳定阶段累计 CPU (s)"; header[9] = "采样 CPU (%)"
    print "| 指标 | rLiveN 中位数 | rLive 中位数 | rLiveN 相对变化 |"
    print "| --- | ---: | ---: | ---: |"
    for (field = 5; field <= 9; field++) {
      n = median("new", field, count["new", field])
      o = median("old", field, count["old", field])
      change = o == 0 ? "N/A" : sprintf("%+.1f%%", (n - o) / o * 100)
      printf "| %s | %.1f | %.1f | %s |\n", header[field], n, o, change
    }
    print ""
    print "差异：启动耗时、PSS、CPU 越低越好；负百分比表示 rLiveN 更低。中位数取每版所有有效轮次，未剔除离群值。"
    print "这是同一模拟器的进程级对比，不等同于真机或播放流畅度测试。"
  }
' "$csv" >"$summary"

printf '\n对比摘要已写入：%s\n' "$summary"
cat "$summary"
