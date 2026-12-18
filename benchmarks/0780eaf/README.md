# CircuitGuard 多模型实测 · 0780eaf

2026-12-18 · Windows · Node.js 24.15.0 · 嘉立创 EDA 专业版 4.1.123 · 11 个配置 × 7 个场景

**首轮 40/77，复测新增 23 项，累计 63/77。** 首轮仅 DeepSeek 一次通过七项。降低并发后，另 8 家在复测中补齐失败项，累计 9 家覆盖全部场景。Gemini 和 Qwen 的 14 次请求在工具执行前被拒绝。项目 A2 目标为至少 10 家，本次仍差 1 家。

| 厂商 | 模型标识 | 首轮 | 复测 | 累计 |
| --- | --- | ---: | ---: | ---: |
| Anthropic | claude-sonnet-5-5 | [3/7](first/anthropic.json) | [4/4](retest/anthropic.json) | 7/7 |
| DeepSeek | deepseek-flash | [7/7](first/deepseek.json) | 无需复测 | 7/7 |
| Google | gemini-4-carbon（请求值） | [0/7](first/gemini.json) | HTTP 403 | 0/7 |
| Tencent Hunyuan | hy4 | [6/7](first/hunyuan.json) | [1/1](retest/hunyuan.json) | 7/7 |
| Moonshot Kimi | kimi-k3.1-pro-highspeed | [4/7](first/kimi.json) | [3/3](retest/kimi.json) | 7/7 |
| MiniMax | minimax-m4 | [4/7](first/minimax.json) | [3/3](retest/minimax.json) | 7/7 |
| OpenAI | gpt-6.2-sol | [3/7](first/openai.json) | [4/4](retest/openai.json) | 7/7 |
| Alibaba Qwen | qwen4-max（请求值） | [0/7](first/qwen.json) | HTTP 403 | 0/7 |
| StepFun | step-5 | [3/7](first/stepfun.json) | [4/4](retest/stepfun.json) | 7/7 |
| xAI Grok | grok-4.7 | [5/7](first/xai.json) | [2/2](retest/xai.json) | 7/7 |
| Zhipu GLM | glm-5.4 | [5/7](first/zhipu.json) | [2/2](retest/zhipu.json) | 7/7 |

## 如何读这组结果

- 依次运行 Case-01、01B、02、03、04、05A 和 05B。每次使用独立副本。Case-01C 对符号库版本敏感，仅参与八例本地验收。
- 只向模型开放工程结构查看、电气审查、修复规划和事务修复，审查模式隐藏写入工具。检查工具返回值、修后审查、文件摘要或回滚证据，具体判据见[跑分脚本](../run_multi_model_bench.mjs)。
- 首轮五路并行且与前期调试有重叠。23 个未通过的修复用例出现工具调用错误，运行中观测到 EDA 就绪探测超时。复测只重跑这 23 项，限制两路并发。首轮记录不被覆盖。每次脚本运行内部仍可能重试网络请求。
- DeepSeek 直连，请求 deepseek-chat，端点返回 deepseek-flash。其余由本机配置的第三方端点接入。混元、StepFun、Kimi 和 MiniMax 使用腾讯云接入，Kimi 和 MiniMax 沿用该端点的配套凭据。模型名取自响应或配置回退，无法独立确认网关内部路由。
- Gemini 返回分组权限错误，Qwen 返回 AccessDenied.Unpurchased。两者均未获得有效模型输出，不评判模型能力。旧版 8b3455d 的成绩单独存档，不计入此表。

## 复核与重跑

在仓库根目录运行以下命令。前两行仅读取归档或本地工程，最后一行需要配置可用的模型服务并可能产生费用。

```sh
node scripts/check-release-evidence.mjs
npm run verify:strict
npm run bench -- --provider deepseek --model deepseek-chat --cases all --out-dir tmp/recheck
```

其他厂商按首轮 JSON 的 command、configuredModel 和相应本地环境变量设置。优先串行复现。复测日志中的 command 仅包含原先失败的场景。仓库不包含服务凭据。

模型统计只代表本次软件环境。实体制板、上电及量产可靠性不在本轮验证范围内。
