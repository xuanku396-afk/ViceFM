# ViceFM R2 维护手册

## 私有媒体和增量同步

`vicefm-media` 使用 R2 Standard。前次已同步的私有基线为 198 项、2,909,271,294 字节。清单涵盖 29 份录音、28 枚图标、24 张海报、2 张共用背景、86 份字幕和 29 份时间轴。12 张新海报和 1 枚 Logo 已增量同步到私有桶。现有 202 项在新版清单内，另外保留 9 项旧版对象。

从共享源码目录运行下列命令。当前目录的 Cloudflare 管理操作使用已授权的 `cf`。准备清单会读取原文件并计算校验值。新版媒体若改变了清单摘要，重新核对变动范围后再同步。

```sh
cf auth whoami
plan=../ViceFM/.build/artwork-refresh/upload-plan.full.json
python3 tools/r2_media.py plan --private-root ../ViceFM --output "$plan"
python3 tools/r2_media.py sync --plan "$plan" --private-root ../ViceFM --account-id ACCOUNT_ID
python3 tools/r2_media.py sync --plan "$plan" --private-root ../ViceFM \
  --account-id ACCOUNT_ID --apply-sha256 CONFIRMED_PLAN_SHA256
```

预检用 SHA-256、字节数和 MD5 确认本机内容，读取云端清单验证现有对象的 ETag、大小及 MIME。同步默认并行传输三个缺失对象，发生暂时错误可以用同一清单继续。内容更新使用新哈希路径，旧对象由维护者在确认无引用后另行处理。R2 REST 单对象上传上限为 300 MB。 [R2 CLI 命令](https://developers.cloudflare.com/r2/reference/cli-commands/)

媒体记录与线上地址统一由 Media Manifest 生成。生产域名确定后，在私人工作目录生成清单。以下域名为配置示例。

```sh
python3 tools/r2_media.py manifest --plan "$plan" --origin https://media.example.com \
  --output ../ViceFM/.build/r2-deployment/hosted-manifest.json
```

私人验收通过临时单桶只读凭证生成签名 GET，在一次性 Chrome 会话内加载。浏览器测试脚本会尝试在结束时立即吊销凭证，凭证最长有效 25 分钟。签名链接留在验收进程内。公开构建要求稳定的匿名 HTTPS 地址。

```sh
./Start-ViceFM.command --preview ../ViceFM --port 3020 --media-port 3021
```

另开一个终端运行测试。R2 CORS 需允许上述页面源 `http://127.0.0.1:3020`。测试依赖与其他浏览器验收相同。

```sh
python3 tests/check_r2_private.py --private-root ../ViceFM --plan "$plan" \
  --site http://127.0.0.1:3020/ViceFM/ --temporary-reader
```

在相同命令末尾加 `--interactive` 可在一次性 Chrome 窗口亲自收听 R2。窗口最多保留 15 分钟。关闭窗口即可结束验收，凭证随即吊销。

本次美术增量计划位于私有工作区的 `.build/artwork-refresh/upload-plan.artwork-only.json`。确认范围后可将上方命令的 `plan` 指向该文件，仅同步 13 个带内容哈希的美术对象。另用同目录的 `upload-plan.full.json` 生成完整在线清单。此前对象和录音可继续供基线清单读取。

## 成本和预警

- 账户邮箱提醒设为 1、5、10 美元。控制台在 **Manage Account → Billing → Billable Usage** 可查看三个已启用阈值。提醒按账户当期按量支出触发。R2 没有由这些提醒执行的账单封顶。 [预算提醒](https://developers.cloudflare.com/billing/manage/budget-alerts/)
- Standard 每月免费额度为 1,000 万次 Class B。50%、80% 和 95% 分别为 500 万、800 万和 950 万。按账户核对当期 R2 Standard Class B 用量。单桶对照在 **R2 Object Storage → vicefm-media → Metrics → Class B Operations → Request count**，时间范围设为当前账单周期。账单汇总在 **Manage Account → Billing → Billable Usage**。 [R2 价格](https://developers.cloudflare.com/r2/pricing/) · [R2 指标](https://developers.cloudflare.com/r2/platform/metrics-analytics/)
- Cloudflare 控制台 **Alerts → Platform Notifications → Usage Based Billing** 可按当前套餐提供的产品和单位设置阈值。只有下拉项明确提供 **R2 Standard Class B Operations** 时，才设置上述三档为 Class B 预警。当前账户的账单用量 CLI 返回 HTTP 403。`cf sql` 的 `events.r2CombinedOperations` 仅提供采样后的综合操作估算，逐动作统计见官方 GraphQL `r2OperationsAdaptiveGroups` 的 `dimensions.actionType` 与 `sum.requests`。 [用量提醒可用性](https://developers.cloudflare.com/notifications/notification-available/#billing) · [逐动作查询示例](https://developers.cloudflare.com/r2/platform/metrics-analytics/#operations)

- Mac 本机每两小时通过 `cf sql` 检查一次 UTC 日历月累计综合操作估算，超过 500 万、800 万、950 万时在当前 Codex 聊天提示，每档每月提示一次。脚本读数包含读写及其他操作，与按账单周期结算的 Class B 指标存在差异。Mac 或 Codex 暂停时读数会延后。

## 自有域名和 CDN

桶在私有验收期间关闭 `r2.dev`，账户当前没有可绑定的域名。托管开发地址自带 Cloudflare 限流，CDN Cache Rules、WAF 可配置 IP 限流和按主机清除缓存需绑定 Cloudflare 管理的自有域名。 [R2 公共对象](https://developers.cloudflare.com/r2/buckets/public-buckets/) · [托管地址限流](https://developers.cloudflare.com/r2/platform/limits/#rate-limiting-on-managed-public-buckets-through-r2dev)

正式发布获准后，在维护者指定的区中配置专用媒体主机。保持 `r2.dev` 关闭。Cloudflare Free 区级规则可按以下配置起步。

1. **R2 Object Storage → vicefm-media → Settings → CORS Policy**。生产规则只允许实际 Pages 源，方法 `GET`、`HEAD`，请求头 `Range`、`If-Range`，暴露 `Content-Range`、`Accept-Ranges`、`ETag`、`Retry-After`，预检缓存 3600 秒。完成后刷新受影响的 CDN 缓存。 [R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/)
2. **Caching → Cache Rules → Create rule**。匹配媒体主机和 `/media/` 前缀，设为 Eligible for cache。带内容哈希的路径可用 7 天边缘 TTL、1 小时浏览器 TTL。对 4xx、5xx 设为不缓存。若规则支持忽略查询字符串，仅对这些匿名哈希对象启用。保留完整 `Content-Length`，确认热、冷请求均返回正确 `206` 和 `Content-Range`。 [缓存规则](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/) · [范围请求](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/#client-side-range-requests)
3. **Security → Security rules → Rate limiting rules**。Free 套餐支持一条按路径、按 IP、10 秒的规则。匹配 `starts_with(http.request.uri.path, "/media/")`，阈值设为每 IP **1,800 次 / 10 秒**，动作 `Block`，持续 10 秒。规则作用于整个 Zone 的该路径，应确认它由 ViceFM 媒体独占。云端计数按数据中心，包含缓存命中。 [规则可用字段和限制](https://developers.cloudflare.com/waf/rate-limiting-rules/#availability)
4. 用全新 Chrome 配置在真正的 Pages 地址播放、定位并复测连续切台，结合 **Security → Events** 检查误拦截和 R2 的回源读量。阈值为实测单客户端快速切台峰值留了约 5.5 倍余量，同一出口 IP 仍由多个会话共享。

本机 Chrome 每轮使用新配置，浏览 10 个 Q 焦点并连续请求 16 次切台。三轮中 10 秒峰值从 414–433 次降到 300–326 次，预热后的 Q 切台提交为 23–30 毫秒。播放器最多预热两个在线邻近源，快速经过的焦点延后预热，播放请求和动画即刻处理。网络旁车最多重试两次，支持 `Retry-After`、指数退避和取消。PWA 缓存应用及清单，音频交由浏览器按需缓冲。

## 紧急关闭公网媒体

```sh
python3 tools/r2_close_public.py
python3 tools/r2_close_public.py --apply --account-id ACCOUNT_ID
```

首条命令检查。执行后会关闭托管和自有域名入口、为已挂接的 CDN 主机清缓存，再验证公开域名开关。脚本保留桶和对象。若自动清缓存权限不足，在对应 Zone 的 **Caching → Configuration → Purge Cache → Custom Purge → Hostname** 清除专用媒体主机。已经保存在听众浏览器里的内容仍由浏览器缓存期限控制。
