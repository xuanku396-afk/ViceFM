# ViceFM

[English](README.md) · [收听指南](docs/USAGE.md) · [托管说明](docs/HOSTING.md)

ViceFM 是独立的网页电台播放器，包含 24 个电台及混音频道、5 个播客、专属频道美术与双语字幕。每个频道的虚拟广播时钟独立推进，切回时会从当前广播位置继续收听。

## 收听与安装

打开网页选择频道，浏览器要求播放手势时点一次即可。按住 **Q** 用方向键浏览，松开 Q 切台。触屏可在电台栏长按并滑动。设置中可以调整字幕语言和时序、查看当前曲目并切换播放方式。

浏览器提供安装功能时，可选择 **安装应用**或**添加到主屏幕**。Service Worker 可离线启动界面。在线录音按需从媒体源串流，私人离线版仍用同一播放器连接原有本地库。

[打开 ViceFM 收听](https://vicefm.dpdns.org/)

## 技术架构

GitHub Pages 提供原生 ES Modules、CSS 和内置 Media Manifest。录音、海报、图标、曲目与双语字幕由 R2 独立承载。播放器使用 HTTP Range 定位录音，通过 Web Audio 绘制律动，最多预热两个邻近源。新频道准备好前，上一台可继续收听。PWA 应用界面和清单一起更新版本。

## 本地开发与部署

已有私人库的维护者可通过两个回环源预览公开界面。Chrome 使用原生 Opus 播放。v0.1.1 在支持 Opus WebCodecs 的 Safari 中修复录音定位与选台背景虚化。PWA 安装更新后，刷新网页或重新打开已安装应用即可使用新版。[发行说明](https://github.com/xuanku396-afk/ViceFM/releases/tag/v0.1.1)

```sh
./Start-ViceFM.command --preview ../ViceFM
```

打开[本机预览](http://127.0.0.1:3014/ViceFM/)。用完整且获准的 `vicefm.media/1` 清单构建。部署工作流由维护者手动启动，校验媒体主机后发布经过审计的站点。 [构建与验收](docs/PUBLISH.md) · [托管说明](docs/HOSTING.md) · [R2 维护手册](docs/R2-OPERATIONS.md)

代码采用 MIT 许可，字体和应用标识遵循各自的授权。ViceFM 是独立项目，与 Rockstar Games 或 Take-Two 无从属关系。 [代码许可](LICENSE) · [媒体条款](MEDIA-LICENSE.md) · [第三方署名](THIRD-PARTY-NOTICES.md)
