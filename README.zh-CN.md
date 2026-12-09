# ViceFM

[English](README.md) · [托管和上线配置](docs/HOSTING.md)

ViceFM 是独立的在线电台播放器，保留原有 24 个电台／混音频道和 5 个播客。打开页面即可选台。浏览器需要一次播放手势时，点击频道或左下角的播放信息。按住 **Q** 可用方向键选台，松开 Q 切换。触屏可在电台栏长按并滑动。设置里可切换字幕语言和查看当前电台曲目。

公开版自动读取项目维护者配置的媒体清单。录音、海报、图标与字幕通过独立媒体源按需加载。私人离线版共用播放器核心、虚拟广播时间轴和动画，继续使用原有本地库。

## 本机验收

已有完整私人媒体库的维护者可以在本机运行公开界面和独立媒体源。现有 Opus 录音用 Chrome 验收。

```sh
./Start-ViceFM.command --preview ../ViceFM
```

打开 [本机在线预览](http://127.0.0.1:3014/ViceFM/)。使用全新配置也可以直接选台，无需挂载本地目录或填写清单。

## 构建与上线

由维护者提供完整的 `vicefm.media/1` 清单，配置 29 个频道的整台录音、现有图标、海报及同版曲目与双语字幕。前端发布到 GitHub Pages。音频和视觉素材走独立对象存储。已配置的 GitHub Actions 工作流在手动运行时校验资源并构建站点。 [启动及验收步骤](docs/PUBLISH.md) · [托管、CORS 和成本](docs/HOSTING.md) · [R2 维护手册](docs/R2-OPERATIONS.md) · [逐台授权记录](docs/CONTENT-AUDIT.md)

播放器代码使用 MIT。字体和 ViceFM 应用标识遵循各自的授权。ViceFM 是独立项目，与 Rockstar Games 或 Take-Two 无从属或授权合作关系。 [代码许可](LICENSE) · [媒体条款](MEDIA-LICENSE.md) · [第三方署名](THIRD-PARTY-NOTICES.md)
