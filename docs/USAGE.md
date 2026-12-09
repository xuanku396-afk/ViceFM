# Listening / 收听

Open ViceFM and click a station or the on-air label. The first click unlocks browser audio. The live dial continues advancing all 29 broadcast clocks independently.

公开版启动时自动读取维护者的清单。选择电台开始收听。按住 Q 后用左右方向键浏览，松开 Q 时切台。触屏可在电台栏长按并滑动。设置菜单提供字幕语言、字幕微调、断点续播和当前电台曲目。

播放器只有很少几个活跃的播放器实例。当前录音按字节范围定位，邻近频道预热。移动浏览器节省流量时会减少远程预热。切台失败时，上一台可继续播放并显示提示。

Browser installation keeps the player shell available offline. The hosted recordings need a media connection. The private player keeps its existing directory connection and offline playback.

公开版的网页和清单由 Service Worker 缓存。在线音频走媒体源和浏览器的缓冲机制。现有私人离线版照常使用本机媒体库。 [托管及构建说明](HOSTING.md)
