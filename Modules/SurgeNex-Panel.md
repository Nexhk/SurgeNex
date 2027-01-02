# SurgeNex 状态面板

Surge 6 信息面板模块，一屏看清 SurgeNex 配置运行状态。配合 [SurgeNex](https://github.com/Nexhk/SurgeNex) 主配置使用。

## 显示内容

- **版本**：当前配置版本 vs 仓库最新版本，是否已是最新
- **规则同步**：AIGC 规则上次同步时间
- **规则资源健康**：外部资源正常/损坏/过期（>72 小时）计数
- **六地区选点**：香港/美国/日本/台湾/韩国/狮城 smart 组当前节点、倍率与权重

倍率解析支持 `0.2x`、`x0.3`、`X0.5`、`BGPx1`、`cn2x1`（CN2 不误判）、纯数字 `| 0.3` 等写法；权重映射：0.x→0.7、1x→1.3、2x→2、3-5x→3。

## 安装

Surge「模块 → 从 URL 安装模块」：

```
https://raw.githubusercontent.com/Nexhk/SurgeNex/main/Modules/SurgeNex-Panel.sgmodule
```

装好后在策略组页顶部出现 SurgeNex 面板，每小时自动刷新，也可点右上角手动刷新。

## 说明

- 单项读取失败显示「读取失败」，面板变橙色提醒，不会整屏报错
- 本地版本号写在 `panel.js` 的 `LOCAL_VERSION`，主配置发新版时同步更新
- 只读面板，不修改任何配置
