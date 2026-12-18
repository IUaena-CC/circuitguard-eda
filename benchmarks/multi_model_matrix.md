# CircuitGuard 多模型厂商横向实测矩阵（`A2` Multi-Vendor Benchmark）

> 本文保留历史测试结果。当前 Case-01 保留电容转人工复核，Case-05A 使用 45 mil。请以[当前验收表](../docs/ACCEPTANCE.md)与[同版模型实测](../benchmarks/0780eaf/README.md)为准。

> **统计规则**：严格遵守赛事规范，使用**同一代码版本**与**同一组标准测试工程（`examples/01..05b`）**验证不同大模型厂商；仅真实实测通过且保留完整日志的厂商计入通过数量，同一厂商仅计 1 次。

- **实测已通过厂商数**：**11** / 目标 **≥ 10 家**（当前代码内置 **16 家**厂商协议适配）
- **同版本一致性核验**：✅ 一致（提交 `8b3455d`）
- **最近更新时间**：2026-12-07T17:34:43.564Z

## 一、实测通过与运行记录汇总

| # | 厂商 (`vendor`) | 实测模型版本 | 协议/路由 | 代码提交 | 用例通过率 | 日志文件 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | **Anthropic** | `claude-sonnet-4-6` | `anthropic` (`direct`) | `8b3455d` | **6/6** (PASS) | [`logs/anthropic.json`](./logs/anthropic.json) |
| 2 | **DeepSeek** | `deepseek-flash` | `openai-compatible` (`direct`) | `8b3455d` | **6/6** (PASS) | [`logs/deepseek.json`](./logs/deepseek.json) |
| 3 | **Google** | `gemini-4-carbon` | `gemini` (`direct`) | `8b3455d` | **6/6** (PASS) | [`logs/gemini.json`](./logs/gemini.json) |
| 4 | **Tencent Hunyuan** | `hy4` | `openai-compatible` (`direct`) | `8b3455d` | **6/6** (PASS) | [`logs/hunyuan.json`](./logs/hunyuan.json) |
| 5 | **Moonshot Kimi** | `kimi-k3.1-pro-highspeed` | `openai-compatible` (`direct`) | `8b3455d` | **6/6** (PASS) | [`logs/kimi.json`](./logs/kimi.json) |
| 6 | **MiniMax** | `MiniMax-M2.5` | `openai-compatible` (`direct`) | `8b3455d` | **6/6** (PASS) | [`logs/minimax.json`](./logs/minimax.json) |
| 7 | **OpenAI** | `gpt-6.2-sol` | `openai-compatible` (`direct`) | `8b3455d` | **6/6** (PASS) | [`logs/openai.json`](./logs/openai.json) |
| 8 | **Alibaba Qwen** | `qwen4-max` | `openai-compatible` (`direct`) | `8b3455d` | **6/6** (PASS) | [`logs/qwen.json`](./logs/qwen.json) |
| 9 | **StepFun** | `step-5` | `openai-compatible` (`direct`) | `8b3455d` | **6/6** (PASS) | [`logs/stepfun.json`](./logs/stepfun.json) |
| 10 | **xAI Grok** | `grok-4.7` | `openai-compatible` (`direct`) | `8b3455d` | **6/6** (PASS) | [`logs/xai.json`](./logs/xai.json) |
| 11 | **Zhipu GLM** | `glm-5.4` | `openai-compatible` (`direct`) | `8b3455d` | **6/6** (PASS) | [`logs/zhipu.json`](./logs/zhipu.json) |

## 二、全量支持厂商清单与一键复现命令（16 家）

| 编号 | 厂商 | 预设 ID | 接入协议 | 默认模型 | 环境变量 | 当前状态 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | OpenAI | `openai` | `openai-compatible` | `gpt-4.1-mini` | `OPENAI_API_KEY` | ✅ VERIFIED (gpt-6.2-sol) |
| 2 | Anthropic | `anthropic` | `anthropic` | `claude-sonnet-4-20250514` | `ANTHROPIC_API_KEY` | ✅ VERIFIED (claude-sonnet-4-6) |
| 3 | Google | `gemini` | `gemini` | `gemini-2.5-flash` | `GEMINI_API_KEY` / `GOOGLE_API_KEY` | ✅ VERIFIED (gemini-4-carbon) |
| 4 | DeepSeek | `deepseek` | `openai-compatible` | `deepseek-chat` | `DEEPSEEK_API_KEY` | ✅ VERIFIED (deepseek-flash) |
| 5 | Alibaba Qwen | `qwen` | `openai-compatible` | `qwen-plus` | `DASHSCOPE_API_KEY` / `QWEN_API_KEY` | ✅ VERIFIED (qwen4-max) |
| 6 | Zhipu GLM | `zhipu` | `openai-compatible` | `glm-4-plus` | `ZHIPU_API_KEY` / `ZHIPUAI_API_KEY` | ✅ VERIFIED (glm-5.4) |
| 7 | ByteDance Doubao | `doubao` | `openai-compatible` | `doubao-1-5-pro-32k-250115` | `ARK_API_KEY` / `DOUBAO_API_KEY` | ⏳ MISSING_KEY |
| 8 | Moonshot Kimi | `kimi` | `openai-compatible` | `moonshot-v1-32k` | `MOONSHOT_API_KEY` | ✅ VERIFIED (kimi-k3.1-pro-highspeed) |
| 9 | MiniMax | `minimax` | `openai-compatible` | `MiniMax-Text-01` | `MINIMAX_API_KEY` | ✅ VERIFIED (MiniMax-M2.5) |
| 10 | Baidu ERNIE | `baidu` | `openai-compatible` | `ernie-4.5-turbo-128k` | `QIANFAN_API_KEY` | ⏳ MISSING_KEY |
| 11 | Tencent Hunyuan | `hunyuan` | `openai-compatible` | `hunyuan-turbos-latest` | `HUNYUAN_API_KEY` | ✅ VERIFIED (hy4) |
| 12 | StepFun | `stepfun` | `openai-compatible` | `step-2-16k` | `STEPFUN_API_KEY` | ✅ VERIFIED (step-5) |
| 13 | Mistral AI | `mistral` | `openai-compatible` | `mistral-small-latest` | `MISTRAL_API_KEY` | ⏳ MISSING_KEY |
| 14 | xAI Grok | `xai` | `openai-compatible` | `grok-3-mini` | `XAI_API_KEY` | ✅ VERIFIED (grok-4.7) |
| 15 | Meta Llama | `meta` | `openai-compatible` | `llama-3.3-70b-versatile` | `GROQ_API_KEY` | ⏳ MISSING_KEY |
| 16 | Ollama Local | `ollama` | `openai-compatible` | `qwen2.5:7b` | `Local Ollama` | ⏳ LOCAL_PROBE_NEEDED |

### 复现命令示例
```bash
# 1. 查看各厂商密钥就绪状态
npm run bench:list

# 2. 自动对所有已配置密钥的模型厂商运行全套 6 个标准测试案例
npm run bench -- --providers all --cases all

# 3. 或通过 OpenRouter / SiliconFlow 单网关横向跑多厂商
npm run bench -- --provider deepseek --via openrouter --cases all
```
