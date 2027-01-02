<p align="center"><img src="icons/SurgeNex.png" width="120" alt="SurgeNex"></p>

<h1 align="center">SurgeNex</h1>

<p align="center">𝑀𝑎𝑡𝑐ℎ 的 Surge 自用配置 · iOS 与 macOS · 适配 Surge 6 及以上</p>
<p align="center">六地区 Smart 选路 · AI 与流媒体独立分流 · 订阅在 Surge 内填写</p>
<p align="center">
  <a href="https://nexhk.github.io/SurgeNex/"><strong>一键部署</strong></a> ·
  <a href="https://raw.githubusercontent.com/Nexhk/SurgeNex/main/SurgeNex.conf">主配置直链</a> ·
  <a href="https://github.com/Nexhk/SurgeNex/actions/workflows/track-upstream.yml">规则同步记录</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Surge-6%2B-007AFF?style=flat-square" alt="Surge 6+">
  <img src="https://img.shields.io/badge/iOS%20%7C%20macOS-000000?style=flat-square&logo=apple&logoColor=white" alt="iOS | macOS">
  <a href="https://github.com/Nexhk/SurgeNex/actions/workflows/track-upstream.yml"><img src="https://img.shields.io/github/actions/workflow/status/Nexhk/SurgeNex/track-upstream.yml?style=flat-square&label=Rules" alt="Rules sync"></a>
  <img src="https://img.shields.io/github/last-commit/Nexhk/SurgeNex?style=flat-square" alt="Last commit">
</p>

## 开始使用

请自备 **Surge 格式的节点订阅**。自动填入需要 Surge iOS 6.1.0+ 或 Surge Mac 6.11.0+。如果不使用订阅模块，也可以直接编辑「我的节点」组的 `policy-path`。

1. 用 Safari 打开[一键部署页](https://nexhk.github.io/SurgeNex/)，导入并选中主配置，启动 Surge。
2. 安装[订阅填入模块](https://raw.githubusercontent.com/Nexhk/SurgeNex/main/Modules/SurgeNex-Sub.sgmodule)，在「模块 → SurgeNex 订阅填入 → 编辑参数」中填写「订阅地址」并保存。
3. 收到「订阅已写入」通知后，打开「我的节点」确认节点已加载，再检查香港、美国等常用地区组。换订阅时修改同一个参数即可。

主配置已启用 Sukka 域名拦截。使用 HTTPS 重写或需要 MITM 的去广告模块时，请在 Surge 内生成证书，在系统中信任并开启 MITM。

> [!IMPORTANT]
> 部署页不收集订阅地址。模块会把地址写入当前主配置，Surge 会用它向订阅服务商请求节点。请勿公开填写后的配置、证书、密钥或含凭据的截图。

## 默认分流

| 服务 | 首次使用时的策略 |
|---|---|
| 主代理 Proxy | 香港节点 |
| AIGC | 美国节点，可切换到新加坡或日本 |
| GitHub、Google Voice | 指向美国节点组 |
| YouTube、Netflix、Disney+、Media | 香港节点 |
| Google、Telegram、Spotify、TikTok | 跟随 Proxy，可单独切换 |
| Apple、Microsoft、Bilibili、PayPal、Games | 直连，部分 CDN 另有直连规则 |

六个地区组按节点名称识别香港、美国、日本、台湾、韩国和新加坡（狮城）。切换服务组的选择后，Surge 会记住选择。

### 倍率感知选路

地区组均为 Smart 类型。Smart 给每个节点算延迟分（首包延迟加权平均 + 丢包惩罚），SurgeNex 通过 `policy-priority` 把节点名里的流量倍率变成权重乘进延迟分：低倍率节点评分占优、更容易被选中，高倍率节点靠后，4 倍及以上直接过滤。省流量和低延迟兼顾，不用手动挑节点。

| 节点倍率 | 权重 | 效果 |
|---|---|---|
| 0.x（如 0.2x） | 0.7 | 评分乘数 0.7，优先 |
| 1x | 1.3 | 评分乘数 1.3 |
| 2x | 2 | 评分乘数 2 |
| 3-5x | 3 | 仅作兜底 |
| 4x 及以上 | — | 过滤，不进组 |
| 无倍率标注 | 1 | 按延迟选 |

倍率写法兼容各机场习惯：`0.2x`、`x0.3`、`X0.5`、`BGPx1`、纯数字 `| 0.3` 均可识别；`cn2x1`（CN2 线路 1 倍）不会误判为 2 倍。

倍率感知选路的思路源自 [shangrenxi](https://github.com/shangrenxi) 的配置。

上表是默认的「均衡」档。装上可选模块「状态面板 + 倍率智选」后，可在策略组页一键切换三档：**省流**（0.x 权重 0.45，强力偏向低倍率）、**均衡**（默认）、**冲刺**（权重全拉平为 1，延迟主导）。4 倍及以上节点三档都过滤。详见 [倍率智选说明](Modules/SurgeNex-Panel.md#倍率智选三档)。

## 可选模块

模块由用户通过 URL 自行安装、自行卸载，不合并进主配置。

### 状态面板 + 倍率智选

一屏看清配置运行状态：当前/最新版本、规则同步时间、规则资源健康、六地区选点与倍率权重、当前倍率档。策略组页另有「倍率 · 省流/均衡/冲刺」三张卡，点刷新一键切换六个地区 Smart 组的倍率权重，带 revision 校验与写后验证。

安装（Surge「模块 → 从 URL 安装模块」）：

```
https://raw.githubusercontent.com/Nexhk/SurgeNex/main/Modules/SurgeNex-Panel.sgmodule
```

三档权重表、切换机制与注意事项见 [详细说明](Modules/SurgeNex-Panel.md)。

### Surge Probe

独立项目。节点黑洞检测（空响应/超时/状态异常）+ 一键临时避让 + 本地网页面板（Safari 打开 `http://surge-probe.invalid/`）。无 MITM、无 http-api 密钥、不监听端口。安装与说明见 [SurgeProbe 仓库](https://github.com/Nexhk/SurgeProbe)。

## 升级与维护

**主配置独立维护。** 更新前先备份当前配置，保留本机订阅、MITM 证书、模块参数及 Tailscale、MCP 设置。规则集更新不会替换本机主配置。

**旧版升级到订阅脚本 v3** 时，检查 `[Proxy Group]` 下是否有下面这行标记。旧配置缺少标记时，手动补上即可，无需删除现有订阅。

```ini
# SURGENEX-SUBSCRIPTION-TARGET
```

GitHub Actions 每日同步 [AIGC](Rules/AIGC.list)、[Unbreak](Rules/Unbreak.list) 和 [GitHub](Rules/GitHub.list)。[Google Voice](Rules/GoogleVoice.list) 手工维护。Surge 按各资源的更新周期拉取规则。自动生成的列表会被后续同步覆盖，个人规则请使用自定义模块。

<details>
<summary>自定义分流、网络选项与模块资源</summary>

安装[自定义分流模块](https://raw.githubusercontent.com/Nexhk/SurgeNex/main/Modules/SurgeNex-Custom.sgmodule)，在「规则地址」填写清单目录的基础 URL，末尾不加 `/`。模块规则优先于主配置，`workers.dev` 先走 Proxy，其余依次匹配 `us.list`、`proxy.list`、`direct.list`。

每个文件一行一条规则，策略由模块指定。以下写法分别匹配单个主机、整个域名及子域、已知 IP 地址段。

```ini
DOMAIN,cdn.example.com
DOMAIN-SUFFIX,example.org
IP-CIDR,192.168.0.0/16,no-resolve
```

默认使用阿里和腾讯 DoH。酒店或机场 Wi-Fi 登录页无法打开时，可检查当前网络的 DNS 可用性。MCP、HTTP API 与 Tailscale 模板位于主配置 `[General]` 末尾，默认关闭。

第三方模块索引 · [墨魚手記](https://ddgksf2013.top) · [Lanxu Space](https://lanxu-space.pages.dev) · [Hey Surge-Modules](https://hey-sayiwanna.github.io/Surge-Modules/) · [LoonKissSurge](https://surge.qingr.moe)

</details>

<details>
<summary>运行分流检查</summary>

在仓库根目录使用 Node.js 20 或更高版本运行以下命令。检查需要联网读取公开规则源。

```bash
node scripts/surgenex-check.cjs
```

脚本检查域名分流、地区筛选及倍率权重。工作流将结果写入运行摘要，回归检查失败不会阻止规则发布。设备上的最终策略还会受启用的模块、实际请求和手动选择影响。

</details>

## 来源与致谢

主配置基于 [Rabbit-Spec Surge-EN](https://github.com/Rabbit-Spec/Surge) v6.0.3，自 2027-01-01 起独立维护。[上游基线](UPSTREAM.md)保留原始版本信息。

感谢 [Rabbit-Spec](https://github.com/Rabbit-Spec/Surge) 的配置与分流规则、[墨鱼](https://github.com/ddgksf2013) 的 AI、Unbreak 和 GitHub 规则、[Sukka](https://github.com/SukkaW/Surge) 的拦截与 CDN 规则，以及 [blackmatrix7](https://github.com/blackmatrix7/ios_rule_script) 的微信规则。原始配置和规则版权归各自作者所有。

本项目用于个人备份与学习研究，请勿用于商业或非法用途。使用前请自行评估适用性及风险。

## 故障排查

| 现象 | 检查 |
|---|---|
| 地区组没有节点 | 节点名是否含地区词/国旗；订阅是否拉取成功（外部资源页看状态） |
| 订阅填入没生效 | 模块参数是否保存；订阅地址是否可达（HTTP 仅建议局域网自建 Sub-Store，公网订阅请用 HTTPS 并确认域名可信） |
| Surge 启动报错/策略组消失 | 配置解析失败，先看报错行；改配置后务必重启验证 |
| 去广告不生效 | skk 两行是否被注释；模块是否启用 |
| AI 站走错地区 | AIGC 组选择是否为美国/狮城/日本 |
