# CircuitGuard 多模型实测 · 89387b4

2026-12-23 · Windows · Node.js 24.15.0 · 嘉立创 EDA 专业版 4.1.123 · 0.2.5 引擎，含有界原生布线重试。

**最终累计 70/84，10 家完整 7/7，Gemini 和 Qwen 各 7 项 HTTP 403 计入分母。原始首轮 60/84；智谱整套换路由复跑后选定首轮 67/84；Anthropic 单轮定向复测恢复 3 例。**

| 厂商 | ID | 实际模型 | 路由 | 选定首轮 | 复测恢复 | 累计 |
| --- | --- | --- | --- | ---: | ---: | ---: |
| Anthropic | `anthropic` | `anthropic/claude-sonnet-5-5` | custom-endpoint | [4/7](first/anthropic.json) | 3 | 7/7 |
| DeepSeek | `deepseek` | `deepseek-flash` | direct | [7/7](first/deepseek.json) | 0 | 7/7 |
| Google | `gemini` | `gemini-4-carbon` | custom-endpoint | [0/7](first/gemini.json) | 0 | 0/7 |
| Tencent Hunyuan | `hunyuan` | `hy4` | custom-endpoint | [7/7](first/hunyuan.json) | 0 | 7/7 |
| Moonshot Kimi | `kimi` | `kimi-k3.1-pro-highspeed` | custom-endpoint | [7/7](first/kimi.json) | 0 | 7/7 |
| MiniMax | `minimax` | `minimax-m4` | custom-endpoint | [7/7](first/minimax.json) | 0 | 7/7 |
| OpenAI | `openai` | `gpt-6.2-sol` | custom-endpoint | [7/7](first/openai.json) | 0 | 7/7 |
| Alibaba Qwen | `qwen` | `qwen4-max` | custom-endpoint | [0/7](first/qwen.json) | 0 | 0/7 |
| StepFun | `stepfun` | `step-5` | custom-endpoint | [7/7](first/stepfun.json) | 0 | 7/7 |
| xAI Grok | `xai` | `grok-4.7` | custom-endpoint | [7/7](first/xai.json) | 0 | 7/7 |
| xiaomi | `xiaomi` | `mimo-v2.6-pro` | direct | [7/7](first/xiaomi.json) | 0 | 7/7 |
| Zhipu GLM | `zhipu` | `glm-5.4` | TokenHub 转发 | [7/7](first/zhipu.json) | 0 | 7/7 |

## 调度和证据选择

- [原始 12 家调度清单](attempts/scheduler-manifest.json) 全部完成，60/84、8 家完整、Gemini/Qwen 403、Anthropic 三例 HTTP 400、智谱原网关七例 HTTP 503。
- 智谱 GLM-5.4 通过已配置腾讯 TokenHub 路由完整重跑七例，7/7。保留[原失败日志](attempts/raw-original/zhipu.json)、[原调度](attempts/zhipu-original.json)、[重跑调度](attempts/zhipu-tokenhub.json)与[整套新日志](first/zhipu.json)。选择整套同厂商同引擎的七例结果；没有跨路由拼接。
- Anthropic 的 Case-03、Case-05A、Case-05B 第一次定向复测 2/3，第二次三例整体 3/3。保留[第一次复测日志](attempts/raw-retest/anthropic-1.json)、[第二次复测日志](attempts/raw-retest/anthropic-2.json)及[最终选定复测](retest/anthropic.json)。
- [证据选择记录](attempts/selection.json) 对原始首轮、整套换路由复跑、子集复测及累计数据逐一记录。

## 离线复核

在源码根目录执行 `node scripts/check-release-evidence.mjs`；历史录像时点 `93d9f89` 使用 `node scripts/check-release-evidence.mjs --revision 93d9f89`。当前严格格式校验见 [strict-89387b4.json](../../docs/reports/strict-89387b4.json)。
