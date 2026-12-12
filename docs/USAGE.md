# Listening / 收听

Click a station or press Space to start listening. Use the arrow keys to change stations, or hold Q to preview a station before tuning. Press `/` to find a channel, song or artist. Selecting a track plays it from the start of that segment. Hearts save favorite stations in this browser.

公开版启动时自动读取维护者的清单。点播放键或按空格开始收听。

| 操作 | 方法 |
| --- | --- |
| 切台 | 点频道图标、上一台或下一台，也可直接按左右方向键 |
| 预览 | 按住 Q，用方向键浏览。松开 Q 确认，Esc 取消。触屏下滑展开，左右滑动浏览，上滑确认 |
| 搜索 | 点电台库或按 `/`，输入电台、曲风、歌曲或艺人。按上下键选择，回车收听 |
| 收藏 | 点击心形按钮，之后在电台库的收藏分类下查看 |
| 选曲 | 点音符列表，或在整台录音的刻度上预览和拖动定位。搜索结果中的曲目也能直接播放 |
| 字幕与声音 | C 开关字幕，M 静音。设置里可调整字幕语言、内容和同步时间 |
| 离线收听 | 在设置的「离线资源」里下载电台、查看进度或删除下载 |
| 全屏 | 支持全屏的浏览器可按 F。播放时静置几秒隐藏控制栏，移动鼠标唤回 |

连续电台模式下，每台的时钟独立前进，暂停或切走时广播也会继续。想保留每台的播放位置，可在设置里选择断点续播。收藏和音量都保存在当前浏览器。

播放器只有很少几个活跃的播放器实例。当前录音按字节范围定位，邻近频道预热。移动浏览器节省流量时会减少远程预热。切台失败时，上一台可继续播放并显示提示。

Browser installation keeps the player shell available offline. The hosted recordings need a media connection. The private player keeps its existing directory connection and offline playback.

公开版的网页和清单由 Service Worker 缓存。在线音频走媒体源和浏览器的缓冲机制。现有私人离线版照常使用本机媒体库。 [托管及构建说明](HOSTING.md)
