# Android 调试

## 环境

在 x86_64 Linux 或 WSL 上准备 NSH 0.10.1、Rust、JDK 17、Android SDK 和 NDK 29。将 adb 加入 PATH，设置 ANDROID_HOME、ANDROID_NDK_HOME 和 JAVA_HOME。交叉编译需要 make、Perl、pkg-config、libclang、curl、tar、xz 和 sha256sum。宿主也需要能构建桌面 Rust 扩展的 FFmpeg 开发库，供 NSH 生成类型。

NSH 0.10.1 构建宿主需要 Android SDK Platform 35 的 android.jar，即使模拟器运行 API 36 也需要它。可用 `sdkmanager "platforms;android-35"` 准备。若本地已在 build/android/sdk 缓存了包含该平台及工具的 SDK，可在运行脚本时将 ANDROID_HOME 和 ANDROID_SDK_ROOT 同时指向它。

使用空白测试 AVD，避免导入个人数据。下面以 API 36 的 x86_64 模拟器为例。脚本根据设备主 ABI 选择 x86_64 或 arm64-v8a。

```bash
rustup target add x86_64-linux-android aarch64-linux-android
adb devices
export ANDROID_SERIAL=emulator-5580
scripts/run-android.sh --port 18879
```

首次启动会下载并核对 OpenSSL 源码包与 FFmpeg 9.0.2 源码，使用 NDK API 26 编译静态库，缓存到 build/android 下。更换 NDK 后应清除相应 ABI 的构建缓存。脚本将依赖路径限定到 Android 目标，最后启动 NSH Debug 宿主。保持进程运行，adb reverse 将模拟器连接到开发服务。

## 存储与验收

AppStorage.initialize 在引擎线程取得应用私有目录。数据库、录制、日志放在数据目录，封面和 FLV 转封装临时文件放在缓存目录。卸载 Debug 宿主会移除这些数据。

Android 冷启动通过 `Settings.getStartupPreferences` 一次读取主题、直播平台、直播间预取、开播通知和两个主页入口。读取失败时各项独立读取，后续手动刷新重新读库。每次开库仍校验版本和必需字段，每张表只查询一次结构。

缓存目录的 `public-live-home.json` 仅保存最近一次公开推荐的第一页，上限 256 KiB。首页只复用 60 秒内与默认平台相符的结果，同时发起实时请求。请求失败时按原有错误流程处理。搜索、分类、播放地址和 TV 个性化推荐都不写入。B 站存在 TV 授权记录时不展示公开缓存。缓存过期或损坏时正常联网加载。

### 触屏操作验收

- 在浅色、深色及减少动态效果模式下检查窄屏和横屏。顶部和两侧避开状态栏与刘海；底部由系统页签处理手势区。播放器、观看记录或软键盘出现时隐藏页签，内容避开键盘和底部安全区，不重复留白。
- 底部在直播、关注、视频、IPTV 和设置之间切换。关闭「设置 → 主页入口 → 视频」后，底栏不再显示视频，重新打开即恢复。进入视频播放、搜索、文章或作者页时隐藏底栏；返回列表根页后恢复。由「设置 → 观看记录」进入历史页，工具栏返回、系统返回或 Escape 应回到设置。点按设置项旁的信息按钮可读说明。
- 在直播或 IPTV 结果区左右滑动切换相邻平台或频道源，首尾不循环。纵向滚动、从系统边缘返回、多指或取消操作不应切换。长按直播卡片可复制、选择关注分组或打开浏览器，不应同时进房。
- 打开直播分类或关注、录制、IPTV 的筛选面板。检查选中项和列表同步；下滑、点关闭或按系统返回应先收起面板。搜索时检查输入法提交和键盘收起后布局恢复。
- 用受控的 HLS 测试源验证播放，可借助 adb reverse 转发本机 HTTP 服务。以媒体时钟连续推进确认起播，不能只看清单或分片。单击画面显隐控制栏，双击暂停或继续；从直播间右上角「更多房间操作」复制链接或展开定时工具。
- 点播竖屏应显示画面在上、详情在下，详情页签和剧集行可滚动；单击画面显隐控制栏、双击暂停或继续，横滑预览时间并在松手后跳转，长按临时 3 倍速。旋转到横屏后画面铺满、详情默认收起；点按右下角面板按钮打开右侧抽屉，点遮罩、关闭键、右滑、系统返回或 Escape 先收起抽屉，再次返回才离开播放页。旋转回竖屏应恢复竖屏详情状态，不沿用横屏的收起状态。
- 直播竖屏画面在上方、主播卡和弹幕在下方，点按画面右侧全屏按钮收起面板进入只看画面，再点按恢复。横屏使用右侧抽屉；检查右滑关闭、遮罩关闭和返回层级。直播间有未完成设置或内部浮层时，返回应先关闭最上层。
- 打开「设置 → 账号与权限」，手机上行内状态与扫码、手动输入按钮不得重叠。打开手动输入 Web 后旋转到横屏并弹出键盘，输入框、取消和保存应同时位于键盘上方且可操作。设置详情滚动到底部时，顶部返回栏保持原位。检查外观、播放与弹幕、网络与 IPTV、录制、数据管理和关于页的弹窗、Sheet、滑块与底部按钮均不被安全区或键盘遮挡。
- 验证录制、停止与本地回放。回放时横滑预览时间、松手跳转；长按临时以 3 倍速播放，松手或取消恢复之前的倍速。直播和 IPTV 画面不响应回放跳转手势。

## 性能采样

在专用模拟器上运行 scripts/android-performance-compare.sh。参数 --yes 会卸载并清空两个测试包。仅使用无个人数据的测试环境。每版预热一次，轮流停止进程并冷启动，保留轮次间的应用缓存。结果与每轮截图写入 build/android-perf，检查截图确认打开了目标页面。

先按前文运行 Debug 宿主，另开终端运行 `nsh dev --server-only --host 127.0.0.1 --port 18880` 并保持运行。以下命令从模拟器取回当前宿主，旧版 APK 路径由 RLIVE_APK 指定。

```bash
adb pull "$(adb shell pm path com.shenss.rliven | cut -d: -f2 | tr -d '\r')" build/android/host.apk
scripts/android-performance-compare.sh --serial "$ANDROID_SERIAL" \
  --new-apk build/android/host.apk --old-apk "$RLIVE_APK" --dev-port 18880 \
  --rounds 4 --settle-ms 7000 --sample-ms 3000 --yes
```

播放对照独立进行。用 FFmpeg 的 testsrc2 和 sine 生成两分钟 1280×720、30 fps 的 H.264/AAC HLS 样片，每段两秒。在样片目录运行 `python3 -m http.server 18987 --bind 127.0.0.1`，用 `adb reverse tcp:18987 tcp:18987` 转发。依次在两版「设置 → 网络与 IPTV → 媒体直链」播放同一个 `http://127.0.0.1:18987/test.m3u8`。点按播放后等待 7 秒，记录四次画面、主进程 PSS、系统 uptime 与进程 CPU 时钟，间隔 5 秒加采集开销。用相邻记录的 CPU 秒数差除以 uptime 差计算三个窗口的占用率。

TotalTime 是 Android 报告的 Activity 启动耗时，首页数据和播放器会继续异步加载。PSS 和 CPU 仅覆盖应用主进程，不含 WebView 独立渲染进程、系统解码服务或宿主机的开发服务。CPU 100% 代表占用一个逻辑核。
