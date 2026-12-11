# ViceFM for Android

本地测试入口，使用同一套 `src/`。Capacitor 提供本地 WebView 外壳，Media3 通过原有 Ogg Opus 地址流式读取或播放已经校验的本机文件。系统媒体控件使用 MediaSession，ExoPlayer 管理音频焦点与耳机断开。原生 PCM 频谱只在界面可见时计算，界面复用已有的弹性频谱与字幕逻辑。

## 本地构建

安装 Node.js 20 或更新版本、Python 3.9 或更新版本、JDK 21、Gradle 8.11.1、Android SDK Platform 35 和 Build Tools 35.0.0。设置 `JAVA_HOME` 与 `ANDROID_HOME`。如果 Gradle 未加入 PATH，可通过 `GRADLE` 指定可执行文件。

```sh
bash android-app/build.sh /path/to/reviewed-media-manifest.json /path/to/ViceFM-private
adb install -r android-app/app/build/outputs/apk/debug/app-debug.apk
```

APK 只打包经过清单 SHA-256 校验的海报、图标、节目单和双语字幕，以及字体和应用文件。音频沿用发布清单中的 HTTPS 地址。生成的素材目录、构建产物和签名密钥放在 Git 之外。默认构建使用本机调试签名。要增加 APK 版本号，可设置 \`ORG_GRADLE_PROJECT_vicefmVersionCode\`。同一签名和应用 ID 的升级用 `adb install -r` 保留下载。开发版适用于本地验收。正式分发前应配置独立保管的发布签名，并核对 APK 内置媒体的再分发权利。

## 原生资源与验证

- 用户下载由 WorkManager 保存进度。完成后按清单校验长度和 SHA-256，写入应用私有目录。取消或删除释放对应文件，暂停保留已下载字节。
- 在线缓存由 Media3 在独立目录管理，LRU 上限为 256 MiB。它可以被系统回收。资源管理会列出永久音频、临时缓存和下载分片的空间。
- 可从资源管理手动检查节目单、字幕及媒体清单。新版本按哈希验证后整体切换，失败时保留上一可用清单。新版录音需要单独下载以匹配该版节目与字幕。
- APK 声明最低 Android 6（API 23），已在 Android 15 上执行自动化验收。另需可运行现有 ES 模块和 CSS 的现代系统 WebView，建议 Chromium 106 或更新版本，含旧 WebView 视口回退。APK 没有 ABI 专用二进制文件，Opus 解码使用设备的 Android 媒体组件。
- 安装到小鹏 L03 的前提是车机允许侧载 APK，并具备兼容的 Android WebView、Opus 媒体组件与 MediaSession 路由。手册中的 Android Auto 与应用中心不能用于确认这些条件，需实机验证。

安装包检查使用 `apksigner verify` 和 `aapt dump badging`。用现有 Playwright 环境运行 `python3 android-app/check_shell.py`，可验证打包界面在移动视口、屏蔽公网请求的条件下启动，以及资源管理调用。测试用模拟桥接层，下载与原生解码需另外在 Android 设备验证。可在专用 Android 模拟器中运行 \`python3 android-app/check_device.py <APK> --upgrade <更高版本 APK>\`，脚本会切换模拟器的飞行模式。真机验收时任选一台音乐电台和一个播客，测试定位、暂停与断点续传、飞行模式收听、系统媒体控制、锁屏、电话或导航打断、横屏及覆盖安装后资源保留。

Capacitor 采用 MIT 许可。AndroidX Media3 和 WorkManager 采用 Apache-2.0 许可。随应用保留共享项目的代码、字体与第三方媒体声明。 [Capacitor](https://github.com/ionic-team/capacitor) · [Media3](https://github.com/androidx/media) · [WorkManager](https://developer.android.com/jetpack/androidx/releases/work)

## Release APK / 正式签名

Build the unsigned release by running `npm ci --ignore-scripts`, `python3 -B pack.py <published-manifest> <local-asset-root>`, and `gradle -PvicefmVersionName=<version> -PvicefmVersionCode=<code> :app:assembleRelease` from this directory. Verify the bundle contains only the publicly reviewed manifest, fonts, artwork, subtitles, and track lists. Use Android SDK `zipalign` followed by `apksigner` with the separately protected release keystore. Verify with `apksigner verify` and publish the APK and SHA-256 checksum.

正式构建使用已公开审查的媒体清单及独立发布密钥。调试或 Cast 测试包使用的是其他签名，Android 无法原地覆盖。正式版之间使用同一签名和递增的 versionCode 即可保留下载资源。
