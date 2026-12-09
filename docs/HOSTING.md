# ViceFM 在线托管

使用 **GitHub Pages + Cloudflare R2 Standard**。Pages 发布轻量播放器和内置 Media Manifest，R2 通过媒体自有域名提供录音、海报、图标、曲目和字幕。浏览器按需请求音频字节范围，项目无需 VPS、数据库或 Workers。

本机验收以两个回环 HTTP 源还原该架构。现有库的在线清单有 198 个媒体对象，共 2,909,271,294 字节，其中音频约 2.894 GB。包含清单的静态站点约 327 KB。现有资源都从原位置读取。 [GitHub Pages 用量限制](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) · [R2 公共对象与自有域名](https://developers.cloudflare.com/r2/buckets/public-buckets/)

## 本地预览

```sh
./Start-ViceFM.command --preview ../ViceFM
```

公开界面在 `http://127.0.0.1:3014/ViceFM/`，媒体源在 `http://127.0.0.1:3015`。新配置的浏览器可以直接播放原有 29 项。媒体源只接受来自指定本机页面源的浏览器请求。预览产生的清单留在私人项目的 `.build/online-preview/` 中。

## 维护者上线前配置

1. 核对 29 台的整段录音、曲目及双语字幕，并补齐 The Vault Radio 的独立图标和 5 个播客的专属海报。记录最终提供的资产来源和传播范围。 [逐台资源状态](CONTENT-AUDIT.md)
2. 在 Cloudflare 选择 R2 Standard，创建专用 bucket，把已批准的对象映射到受控自有媒体域名。正式流量走自有域名，`r2.dev` 适合开发调试。保持 S3 管理凭证在维护者环境。此流程中的上传与公开访问须等最终批准。 [R2 自有域名与开发地址](https://developers.cloudflare.com/r2/buckets/public-buckets/)
3. 保留带版本或内容哈希的对象路径。可用预览生成的 Media Manifest 对照原始映射，把资源地址统一换成已部署域名，并补齐 6 个缺项。清单的 `recording.id`、时长、变体字节数、哈希以及每个曲目和字幕文件的 `recordingId` 必须与同版录音一致。 `artwork.backdrop` 可作为现有原版共用背景的柔焦回退。
4. 将生产清单放在稳定的 HTTPS 地址，设置 GitHub Actions 仓库变量 `VICEFM_MEDIA_MANIFEST_URL` 和 `VICEFM_SITE_ORIGIN`。后者填写 Pages 的源，例如 `https://your-account.github.io`。项目仓库名属于路径。将 Pages 来源设为 GitHub Actions，等待正式发布批准后再手动运行工作流。 [GitHub Pages 自定义工作流](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)

### CORS、缓存与定位

本项目使用 `cf` CLI 管理 Cloudflare。获得发布批准后，用 `cf auth login` 连接账户。通过 `cf r2 buckets create --name vicefm-media --storage-class Standard` 创建媒体 bucket。使用 `cf r2 objects put` 上传已获准的对象并指定其 MIME。现有最大的音频对象为 266,208,186 字节，符合该命令的 300 MB 单对象上限。使用 `cf r2 buckets domains custom create` 为 bucket 接入自有域名，填写对应 Zone ID。 [R2 CLI 命令参考](https://developers.cloudflare.com/r2/reference/cli-commands/)

把下列规则保存为 `cors.json`，将示例源换成实际 Pages 源。对象的音频 MIME 应与清单一致。直接对象 URL 对一个字节范围请求应返回 `206`、正确的 `Content-Range` 和 `Content-Length`。 [R2 CORS 配置](https://developers.cloudflare.com/r2/buckets/cors/) · [Cloudflare 的范围请求行为](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/#client-side-range-requests)

```json
{
  "rules": [
    {
      "allowed": {
        "origins": ["https://your-account.github.io"],
        "methods": ["GET", "HEAD"],
        "headers": ["Range", "If-Range"]
      },
      "exposeHeaders": ["Content-Range", "Accept-Ranges", "ETag"],
      "maxAgeSeconds": 3600
    }
  ]
}
```

```sh
cf r2 buckets cors replace vicefm-media --body @cors.json
cf r2 buckets cors get vicefm-media
```

给带版本的对象配置长期缓存。通过 CDN 缓存规则覆盖需要的音频、图片及旁车文件类型，复测缓存命中与未命中的 206 响应。CORS 更新后刷新受影响的 CDN 缓存。前端 Service Worker 缓存应用和同版清单，音频不进入应用缓存。 [R2 CDN 缓存](https://developers.cloudflare.com/cache/interaction-cloudflare-products/r2/)

### 预计月成本

使用 R2 Standard，单套现有媒体约 2.91 GB。下表先按每次一小时会话造成 50 次 R2 Class B 读取估算，不计 CDN 命中降低源站请求的收益。浏览器切台频率和缓存命中会改变实际数字。若达到每小时 200 次 R2 读取，10 万会话约为 3.60 美元，100 万会话约为 68.40 美元。当前 Standard 免费额度为每月 10 GB-month、100 万 Class A 请求和 1,000 万 Class B 请求。Class B 超额每百万次 0.36 美元，互联网出站流量免费。 [R2 官方价格](https://developers.cloudflare.com/r2/pricing/)

| 每月一小时会话 | 估计 R2 读取 | R2 Standard 月费 |
| ---: | ---: | ---: |
| 1,000 | 5 万 | 约 0 美元 |
| 10,000 | 50 万 | 约 0 美元 |
| 100,000 | 500 万 | 约 0 美元 |
| 1,000,000 | 5,000 万 | 约 14.40 美元 |

费用以账户剩余免费额度为前提，域名、税费及其他项目另计。Cloudflare 已公布 Standard 超额存储涨至每 GB-month 0.0185 美元，2027 年 1 月 1 日起新订阅适用，既有按量账户在 2027 年 3 月 15 日切换。当前一份库仍在常规免费存储额度内。高流量时另核对 Pages 的月度软限额，并以实际 R2 回源请求量更新模型。 [Cloudflare 价格变动公告](https://developers.cloudflare.com/changelog/post/2026-12-08-r2-pricing-update/) · [Pages 限额](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)
