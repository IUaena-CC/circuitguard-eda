# CircuitGuard 多模型实测 · 0780eaf（历史归档）

本轮结果见 [b894c1d 实测](../b894c1d/README.md)。

2026-12-18 · Windows · Node.js 24.15.0 · 嘉立创 EDA 专业版 4.1.123 · 12 个配置 × 7 个场景

**首轮 47/84，复测新增 23 项，累计 70/84。** 原 11 家首轮 40/77，随后单独串行运行小米 MiMo，首轮 7/7。**A2 已达项目目标**。按模型开发厂商去重，12 家中 10 家在同一版 `0780eaf` 上累计通过全部 7 个场景。DeepSeek 和小米 MiMo 首轮全过，另 8 家复测补齐。Gemini 和 Qwen 均因 HTTP 403 受阻。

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
| 小米 MiMo | mimo-v2.6-pro | [7/7](first/xiaomi.json) | 无需复测 | 7/7 |

## 如何读这组结果

- 依次运行 Case-01、01B、02、03、04、05A 和 05B。每次使用独立副本。Case-01C 对符号库版本敏感，仅参与八例本地验收。
- 只向模型开放工程结构查看、电气审查、修复规划和事务修复，审查模式隐藏写入工具。检查工具返回值、修后审查、文件摘要或回滚证据，具体判据见[跑分脚本](../run_multi_model_bench.mjs)。
- 原 11 家首轮五路并行且与前期调试有重叠。23 个未通过的修复用例出现工具调用错误，运行中观测到 EDA 就绪探测超时。复测只重跑这 23 项，限制两路并发。首轮记录不被覆盖。每次脚本运行内部仍可能重试网络请求。
- DeepSeek 直连，请求 deepseek-chat，端点返回 deepseek-flash。其余由本机配置的第三方端点接入。混元、StepFun、Kimi 和 MiniMax 使用腾讯云接入，Kimi 和 MiniMax 沿用该端点的配套凭据。模型名取自响应或配置回退，无法独立确认网关内部路由。
- Gemini 返回分组权限错误，Qwen 返回 AccessDenied.Unpurchased。两者均未获得有效模型输出，不评判模型能力。旧版 8b3455d 的成绩单独存档，不计入此表。

## 第十家厂商的接入与复核

按模型开发厂商去重。小米 MiMo 和腾讯混元通过同一个腾讯云端点接入，分别对应不同厂商。MiMo Pro 与 Flash 若同时运行也只计小米一家。型号归属见[小米 MiMo 技术说明](https://mimo.xiaomi.com/blog/mimo-v2-6-tool-call-repetition)，服务型号见[腾讯云 TokenHub 模型目录](https://cloud.tencent.com/document/product/1823/130659)。

- 本次使用 `0780eaf` 已有的 OpenAI 兼容自定义入口，模型名为 `mimo-v2.6-pro`。日志保留 `providerId=xiaomi` 和原始 `via=direct`。该字段只表示没有指定内置 `--via` 选项。实际请求走腾讯云 TokenHub，并非小米官方直连。日志中的返回型号可能回退到请求值，另有独立短请求返回 HTTP 200 与同名模型。
- Gemini 的当前网关分组无权限。Qwen 的模型列表可读取，但对 Qwen4-Max、Qwen4-35B-A3B、Qwen3.8-Max/Flash、Qwen3.7-Max/Plus/Flash 与 Qwen3.6-Plus 的调用均返回 `403 AccessDenied.Unpurchased`。另一个可列出 Qwen 的端点返回 `400 Arrearage`。这些探测不计入七例成绩。
- 在项目根目录执行下列命令即可复现小米测试。在本机设置 `HUNYUAN_BASE_URL=https://tokenhub.tencentmaas.com/v1`，并通过 `HUNYUAN_API_KEY` 提供该端点已开通 MiMo 的密钥。可先加 `--dry-run` 检查本地配置，离线检查无法确认服务端权限。子进程使用该端点配套凭据，不修改已有环境文件。命令会产生模型调用费用。

```sh
node scripts/bench-xiaomi.mjs
```

## 复核与重跑

在仓库根目录运行以下命令。前两行仅读取归档或本地工程，最后一行需要配置可用的模型服务并可能产生费用。

```sh
node scripts/check-release-evidence.mjs --revision 0780eaf
npm run verify:strict
npm run bench -- --provider deepseek --model deepseek-chat --cases all --out-dir tmp/recheck
```

其他厂商按首轮 JSON 的 command、configuredModel 和相应本地环境变量设置。优先串行复现。复测日志中的 command 仅包含原先失败的场景。仓库不包含服务凭据。

模型统计只代表本次软件环境。实体制板、上电及量产可靠性不在本轮验证范围内。
