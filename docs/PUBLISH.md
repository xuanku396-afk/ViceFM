# Build and acceptance / 构建和验收

## 本机代码与在线播放验收

```sh
python3 -m pip install --require-hashes -r requirements.lock
python3 -m playwright install chromium
node tests/check_digest.mjs
node tests/check_network.mjs
node tests/check_audio_session.mjs
python3 tests/check_controls.py
python3 tools/audit_release.py --source-only --history
python3 tests/check_public.py
python3 tests/check_public.py --private-root ../ViceFM
```

测试依赖 FFmpeg 生成临时测试录音。通过 `VICEFM_CHROMIUM` 可以选择系统 Chrome。 `--engine webkit` 验证 WebKit 和 AAC 的测试路径。

## 生产清单获准之后

```sh
python3 tools/build.py --media-manifest /path/to/approved-media-manifest.json
python3 tools/check_media_host.py dist/media-manifest.json --site-origin https://your-account.github.io
python3 tools/audit_release.py --history
python3 tools/build.py --check --zip release/ViceFM-v0.1.0.zip
(cd release && shasum -a 256 ViceFM-v0.1.0.zip > SHA256SUMS)
```

清单须覆盖 29 项可定位的录音、独立图标、专属海报及同版曲目与字幕，地址使用获准公开的 HTTPS 资源。检查会请求音频首尾字节范围、核对 MIME 和曲目及字幕哈希。完整录音哈希在准备对象时核对。 [媒体托管](HOSTING.md) · [R2 维护](R2-OPERATIONS.md)

1. 在目标 GitHub 账号核对同名仓库。获准发布后，从独立公开源码仓库创建 `ViceFM`，推送经过审计的 `main`，使用 GitHub Actions 作为 Pages 来源。
2. 设置 `VICEFM_MEDIA_MANIFEST_URL` 为生产清单的 HTTPS 地址，`VICEFM_SITE_ORIGIN` 为真实 Pages 源，例如 `https://your-account.github.io`。手动运行 Pages 工作流。
3. 在无缓存、无账号的浏览器配置里验收 `/ViceFM/` 路径和 29 项实际媒体。以下命令使用本机基准数据核对期望的字幕，测试浏览器只接入实际站点和媒体主机。

```sh
python3 tests/check_public.py --site https://your-account.github.io/ViceFM/ \
  --media-origin https://media.example.com --private-root ../ViceFM
python3 tests/check_install.py --headed --site https://your-account.github.io/ViceFM/
```

4. 分开记录海外和大陆实际客户端结果，包括网络出口、运营商、DNS、TLS、首字节、首播、Range 及快速切台。大陆验收使用可确认的大陆直连宽带或移动网络，遇到 DNS、TLS、音频缓冲和 CDN 限流问题分别记录。 [Cloudflare 中国网络的产品覆盖](https://developers.cloudflare.com/china-network/reference/available-products/)
5. 站点通过验收后，在受检提交创建 `v0.1.0` 标签和 Release，附上已审计的 ZIP、`SHA256SUMS` 及双语版本说明。站点本身继续由 Pages 提供，媒体对象通过独立清单更新。

Repository description: Independent web radio with bilingual captions, live station clocks and an installable PWA.

Suggested topics: `internet-radio`, `pwa`, `web-audio`, `streaming-audio`, `github-pages`, `cloudflare-r2`.

Use patch versions for fixes, minor versions for backwards-compatible features, and major versions for changes that break Media Manifest compatibility. Keep release notes in [CHANGELOG.md](../CHANGELOG.md).
