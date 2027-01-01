<h1 align="center">𝑀𝑎𝑡𝑐ℎ的「Surge_Nex」配置</h1>

<p align="center">
基于 <a href="https://github.com/Rabbit-Spec/Surge">Rabbit-Spec Surge-EN</a> 底版的个人自用配置 · 独立维护，不再自动跟随上游
</p>

<p align="center">
<img src="https://img.shields.io/badge/Surge-6-blue.svg?style=flat-square" alt="Surge 6">
<img src="https://img.shields.io/badge/Platform-iOS%20%7C%20macOS-lightgrey.svg?style=flat-square" alt="Platform">
<img src="https://img.shields.io/badge/独立维护-规则每日同步-green.svg?style=flat-square" alt="Auto Sync">
<img src="https://img.shields.io/badge/规则-外部资源自动更新-orange.svg?style=flat-square" alt="Rules">
</p>

<p align="center">
<a href="https://nexhk.github.io/SurgeNex/"><img src="https://img.shields.io/badge/一键部署-nexhk.github.io%2FSurgeNex-0a84ff.svg?style=for-the-badge" alt="一键部署"></a>
</p>

---

### 快速开始

打开 **[一键部署页](https://nexhk.github.io/SurgeNex/)**，按顺序四步完成：

```mermaid
flowchart LR
    A[1 导入主配置] --> B[2 安装订阅模块]
    B --> C[3 填入订阅地址]
    C --> D[开启 MITM 启动]
```

| 步骤 | 做什么 |
|---|---|
| 1 导入主配置 | 点按钮唤起 Surge 导入 `SurgeNex.conf` 并选中 |
| 2 安装订阅模块 | 一键安装本项目订阅填入模块 |
| 3 填入订阅地址 | 模块参数「订阅地址」粘贴机场链接，自动写入主配置 |
| 4 开启 MITM | Surge 内生成证书并在系统设置中信任 |

> 旧版升级提示：订阅模块 v3 起要求主配置 `[Proxy Group]` 下含 `# SURGENEX-SUBSCRIPTION-TARGET` 标记；旧版主配置请手动补该标记或重新导入最新版，否则换订阅时自动填入会被拒绝（现有订阅不受影响）。
> 订阅、证书、密钥只保存在本机，不经过任何第三方服务器，也不要提交到任何仓库。
> 配置文件直链：https://raw.githubusercontent.com/Nexhk/SurgeNex/main/SurgeNex.conf

---

### 特色

- **独立维护** — 2027-01-01 起不再自动跟随 Rabbit 上游；每日自动同步 AIGC/Unbreak/GitHub 三份规则，Google Voice 手工维护。
- **AIGC 合并规则** — Rabbit AIGC + 墨鱼 Ai 两份规则合并去重（过滤共享平台后缀，精确域名保留），每日自动同步，AI 流量美国出口优先。
- **规则修正层** — Unbreak + 微信直连放最前面，防去广告误杀。
- **订阅模块填入** — 订阅地址填在模块参数里，自动写入主配置；换机场改参数即可，不用编辑配置。
- **可选模板** — MCP / HTTP API、Tailscale 组网以注释模板放在对应段落，取消注释填自己的密钥即用，默认关闭。
- **模块自装** — 去广告等模块不合并进配置，用 URL 自行安装，不想要随时卸载。

### 策略组

| 组名 | 说明 |
|---|---|
| Proxy | 主代理，地区节点智能选择 |
| Apple | 苹果服务，直连优先 |
| AIGC | AI 服务，美国优先 |
| Google | 谷歌服务 |
| Telegram | 电报 |
| Netflix / Disney+ / YouTube | 流媒体，香港优先 |
| Spotify / TikTok | 流媒体，Proxy 优先 |
| Bilibili | 哔哩哔哩，直连优先 |
| Media | 国外媒体 |
| Microsoft / PayPal / Games | 微软 / 贝宝 / 游戏平台，直连优先 |
| 香港 / 美国 / 日本 / 台湾 / 韩国 / 狮城节点 | Smart 智能选路，按节点名正则分组（狮城 = 新加坡） |

> 节点名需含地区关键词（香港/HK、美国/US 等），Smart 组按正则自动分组。

### 远程规则集

规则全部走外部资源，Surge 自动拉取更新；改 `Rules/` 下的 `.list` 即可生效。

| 文件 | 用途 | 更新 |
|---|---|---|
| `Rules/AIGC.list` | AI 规则合并去重 | 每日自动同步 |
| `Rules/Unbreak.list` | 规则修正 | 每日自动同步 |
| `Rules/GitHub.list` | GitHub 分流 | 每日自动同步 |
| `Rules/GoogleVoice.list` | Google Voice 固定美国 | 手工维护 |

#### 自定义分流写法规范

| 写法 | 匹配范围 | 什么时候用 |
|---|---|---|
| `DOMAIN,cdn.example.com` | 精确主机名 | 只处理这一个主机（如某个 CDN 节点） |
| `DOMAIN-SUFFIX,example.com` | 域名及全部子域 | 整个站点直连/代理，**默认选这个** |
| `DOMAIN-KEYWORD,example` | 域名任意位置含该子串 | 慎用，易误杀无关域名 |
| `IP-CIDR,192.168.0.0/16,no-resolve` | IP 段 | 内网段、固定 IP；加 `no-resolve` 避免反查 |

原则：能用 DOMAIN-SUFFIX 就不用 KEYWORD；只想处理单个主机才用 DOMAIN。

---

### 模块清单（自行用 URL 安装）

| 模块 | 作者 | 链接 |
|---|---|---|
| SurgeNex 订阅填入（本项目） | 𝑀𝑎𝑡𝑐ℎ | https://raw.githubusercontent.com/Nexhk/SurgeNex/main/Modules/SurgeNex-Sub.sgmodule |
| SurgeNex 自定义分流（本项目） | 𝑀𝑎𝑡𝑐ℎ | https://raw.githubusercontent.com/Nexhk/SurgeNex/main/Modules/SurgeNex-Custom.sgmodule |

### 推荐模块网站

- **[墨魚手記](https://ddgksf2013.top)** — 墨鱼的个人资源索引站，影视、动漫、工具、阅读、音乐与 QX/Surge 脚本模块入口一应俱全；去开屏、哔哩哔哩、V2ex、百度地图等常用去广告模块都从这里一键添加。
- **[Lanxu Space](https://lanxu-space.pages.dev)** — 为 Surge、Egern、Mihomo、Quantumult X、Loon 等八款代理客户端整理的规则、模块、小组件与图标集目录，搜到、导入，就这么简单；多端用户找资源很方便。
- **[Hey Surge-Modules](https://hey-sayiwanna.github.io/Surge-Modules/)** — Hey-sayiwanna 的去广告与精简模块一键安装页，腾讯视频、闲鱼、微博等主流 App 适配四端代理，底栏精简、广告残留处理细致，更新勤快。
- **[LoonKissSurge](https://surge.qingr.moe)** — Surge 模块仓库索引（Ling KeQing 维护，Fork Sukka），模块分类齐全、支持一键导入远程/本地模块；装去广告模块前先按站内提示装好广告平台与 HTTPDNS 两个基础拦截器。

---

### 恢复步骤

1. 打开一键部署页，导入 `SurgeNex.conf`。
2. 安装订阅填入模块，在模块参数「订阅地址」填自己的订阅链接。
3. 生成 MITM 证书并信任，开启 MITM。
4. 需要 Tailscale / MCP 的，取消配置中对应模板的注释并填自己的 auth-key / 密钥。
5. 按需从推荐模块网站安装模块。

---

### 特别感谢

- **[@Rabbit-Spec](https://github.com/Rabbit-Spec)** — Surge 配置与模块作者，维护 Surge-EN 等多套精简配置、Smart 策略组方案与一键部署站，是 Surge 社区里把「开箱即用」做得最完整的作者之一。
- **[@ddgksf2013（墨鱼）](https://github.com/ddgksf2013)** — 墨魚手記站长，长期维护 Quantumult X / Surge 的规则、重写与去广告模块，覆盖应用广、更新勤，是中文代理圈的资源枢纽。
- **[@Sukka](https://github.com/SukkaW)** — 前端工程师与开源作者，维护 ruleset.skk.moe 规则集与 Surge 相关工具，规则质量与工程规范在社区里有口皆碑。
- **[@blackmatrix7](https://github.com/blackmatrix7)** — ios_rule_script 维护者，为 Surge、Quantumult X、Loon、Shadowrocket 等多端提供统一维护的分流规则库。

---

### 来源与归属

- 主配置底版为 Rabbit-Spec 的 Surge-EN，仓库内 `upstream/Surge-EN.conf` 为其副本，仅作历史对照基线，版权归原作者。
- 规则集来源：Rabbit-Spec Surge 规则、墨鱼 Ai 规则（与 Rabbit AIGC 合并去重）、Sukka ruleset.skk.moe、blackmatrix7 ios_rule_script（WeChat 规则）、ddgksf2013 Unbreak 规则。各规则版权归原作者，本仓库仅引用与合并。
- 本仓库自研部分：合并脚本、订阅填入模块、自定义分流模块、一键部署页。

### DNS 说明

默认 `dns-server = 223.5.5.5, 119.29.29.29`，`encrypted-dns-server` 为阿里 + 腾讯国内 DoH：运营商看不到查询内容，查询记录集中在阿里/腾讯；DoH 不可达时无明文回退，captive portal（酒店/机场 WiFi 登录页）可能解析失败。境外用户建议改 `encrypted-dns-server = https://1.1.1.1/dns-query` 或注释掉该行恢复明文 DNS。

---

# 免责声明

- 本仓库内容仅为个人自用备份与学习研究，不保证合法性、准确性、完整性和有效性，请自行判断。
- 请勿将本仓库内容用于商业或非法目的，否则后果自负。
- 使用本配置造成的任何问题，作者概不负责。
