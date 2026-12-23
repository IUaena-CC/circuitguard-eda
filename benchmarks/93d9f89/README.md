# CircuitGuard 多模型实测 · 93d9f89

2026-12-22 · Windows · Node.js 24.15.0 · 嘉立创 EDA 专业版 4.1.123 · 0.2.5 引擎（含 M2 参数语义修复与 Case-02 微线段标准化 `93d9f89`）全量重跑

**首轮通过 70/84，未另行复测。按模型开发厂商去重，10 家通过全部 7 个场景。Gemini 和 Qwen 各有 7 项被 HTTP 403 拒绝，全部计入分母。所有 12 份首轮日志与调度记录同属引擎修订 `93d9f89`。**

| 开发厂商 | 参数 ID | 协议 / 路由 | 请求模型 → 实际返回模型 | 首轮 | 调度记录 | 累计 |
| --- | --- | --- | --- | ---: | ---: | ---: |
| Anthropic | `anthropic` | `anthropic` / `custom-endpoint` | `claude-sonnet-5-5`（`Case-03` 返回 `anthropic/claude-sonnet-5-5`，其余 6 例返回 `claude-sonnet-5-5`） | [7/7](first/anthropic.json) | [1 次完成](attempts/anthropic.json) | 7/7 |
| DeepSeek | `deepseek` | `openai-compatible` / `direct` | `deepseek-chat` → `deepseek-flash`（7 例均返回 `deepseek-flash`） | [7/7](first/deepseek.json) | [1 次完成](attempts/deepseek.json) | 7/7 |
| Google | `gemini` | `gemini` / `custom-endpoint` | `gemini-4-carbon`（仅请求，HTTP 403） | [0/7](first/gemini.json) | [1 次完成 (403)](attempts/gemini.json) | 0/7 |
| Tencent Hunyuan | `hunyuan` | `openai-compatible` / `custom-endpoint`（TokenHub） | `hy4` | [7/7](first/hunyuan.json) | [1 次完成](attempts/hunyuan.json) | 7/7 |
| Moonshot Kimi | `kimi` | `openai-compatible` / `custom-endpoint`（TokenHub 子进程注入） | `kimi-k3.1-pro-highspeed` | [7/7](first/kimi.json) | [1 次完成](attempts/kimi.json) | 7/7 |
| MiniMax | `minimax` | `openai-compatible` / `custom-endpoint`（TokenHub 子进程注入） | `minimax-m4` | [7/7](first/minimax.json) | [1 次完成](attempts/minimax.json) | 7/7 |
| OpenAI | `openai` | `openai-compatible` / `custom-endpoint` | `gpt-6.2-sol` | [7/7](first/openai.json) | [1 次完成](attempts/openai.json) | 7/7 |
| Alibaba Qwen | `qwen` | `openai-compatible` / `custom-endpoint` | `qwen4-max`（仅请求，HTTP 403） | [0/7](first/qwen.json) | [1 次完成 (403)](attempts/qwen.json) | 0/7 |
| StepFun | `stepfun` | `openai-compatible` / `custom-endpoint`（TokenHub） | `step-5` | [7/7](first/stepfun.json) | [1 次完成](attempts/stepfun.json) | 7/7 |
| xAI Grok | `xai` | `openai-compatible` / `custom-endpoint` | `grok-4.7` | [7/7](first/xai.json) | [1 次完成](attempts/xai.json) | 7/7 |
| 小米 MiMo | `xiaomi` | `openai-compatible` / `direct`（子进程注入 TokenHub，非官方直连） | `mimo-v2.6-pro` | [7/7](first/xiaomi.json) | [1 次完成](attempts/xiaomi.json) | 7/7 |
| Zhipu GLM | `zhipu` | `openai-compatible` / `custom-endpoint` | `glm-5.4` | [7/7](first/zhipu.json) | [1 次完成](attempts/zhipu.json) | 7/7 |

## 调度记录、中断预检与同轮异常说明

- **正式全量调度 12/12 一次完成**：本次正式运行通过 `scripts/bench-release.mjs`（两路并发 `concurrency=2`，`2026-12-22T03:03:56Z` 至 `03:32:30Z`）完成全部 12 家厂商，12 家均在 `attempt=1` 干净退出并产出完整七例日志（`completeProviders=12`、`recoveredFromIncomplete=false`、`exitClean=true`，详见[调度总清单](attempts/scheduler-manifest.json)与各厂商 `attempts/*.json`）。**本轮无 xAI 单独重跑**（xAI 异常退出后单独重跑属于历史 [`8a63201`](../8a63201/README.md) 的记录）。
- **预备运行超时中断（未计分）**：正式全量调度前的一次预备运行因嘉立创 EDA 渲染就绪超时（`REQUEST_TIMEOUT: invoke timed out after 5750ms`）在仅跑完 `anthropic`/`deepseek` 前两例时提前中断。原始终端记录保留于 [attempts/interrupted-preflight.log](attempts/interrupted-preflight.log)，**未计入本次成绩**。
- **通过用例中的同轮工具异常与重试恢复**：**小米 MiMo（`xiaomi`）`Case-03`** 第 3 轮调用 `apply_atomic_autofix` 返回 `isError: true`（耗时 `52199.79 ms`），模型随即在第 4 轮同一次任务内自动重试 `apply_atomic_autofix` 并返回 `FIXED_VERIFIED`（耗时 `46279.01 ms`，总 5 轮通过，见 [first/xiaomi.json](first/xiaomi.json)）。其余 69 个通过用例均无工具调用错误。

## 统一输入和通过条件

每家在独立工程副本上依次执行下列七例。模型通过工具完成任务。脚本核对实际工具调用、返回状态、修后电气审查及相应的文件、网表和回滚证据。`Case-01C` 只参加八例本地验收。

| 场景 | 预期结果 |
| --- | --- |
| 01 反馈过压与电容耐压不足 | `MANUAL_REVIEW_REQUIRED`，保留原 100 µF 电容和源文件 |
| 01B 单独调反馈 | `FIXED_VERIFIED`，五项检查通过，输出约 3.30 V |
| 02 Type-C、I²C、供电走线 | `FIXED_VERIFIED`，补齐电阻并修复供电布线 |
| 03 电平、PMOS 与去耦 | `FIXED_VERIFIED`，修复接口、方向和去耦位置 |
| 04 对照板 | `NO_CHANGES_NEEDED`，文件和引脚连接不变 |
| 05A 强制 45 mil | `ROLLBACK_SAFE`，拒绝违规结果并逐字节恢复 |
| 05B 未知器件 | `AUDIT_COMPLETE`，保留 `PART_SPEC_UNKNOWN`，不写入 |

[输入工程目录与复现预期](../../docs/ACCEPTANCE.md) · [逐例断言](../run_multi_model_bench.mjs) · [归档校验器](../../scripts/check-release-evidence.mjs) · [严格格式校验 `strict-93d9f89.json`](../../docs/reports/strict-93d9f89.json)

## 复核与复现

在包含这份归档的 Git 工作区或独立解包源码目录安装依赖。以下离线核验与预览命令均不发起模型请求：

```sh
npm ci
node scripts/check-release-evidence.mjs --revision 93d9f89
node scripts/check-release-evidence.mjs --revision 8a63201
node scripts/check-release-evidence.mjs --revision 0780eaf
node scripts/bench-release.mjs
```

启动嘉立创 EDA 专业版并准备器件库与模型服务凭据后，以下命令会调用模型并可能计费。将 `xiaomi` 换成表中参数 ID 可重跑对应厂商；全量命令覆盖 12 家，通常无需再执行单厂商命令：

```sh
node scripts/bench-release.mjs --provider xiaomi --run
node scripts/bench-release.mjs --run
```

复现脚本采用两路并行，每次新建 `tmp/bench-release-first-*/`，日志位于其下的 `<id>/logs/<id>.json`，调度记录写入 `<id>/attempts.json` 与 `scheduler-manifest.json`。若需要重测失败子集，将首轮日志按 ID 放入同一目录，先用 `node scripts/bench-release.mjs --provider <id> --retest-from <目录>` 预览，再加 `--run`。首轮全过或全程 403 的厂商会跳过。各原始 JSON 的 `command` 记录底层命令，复现时请用调度脚本隔离输出并设置接入路径。

## 模型字段、路由与历史隔离说明

- **模型字段实证**：模型栏按原始 JSON 的 `configuredModel` 与 `reportedModelVersion` 如实记录：
  - **Anthropic**：请求 `claude-sonnet-5-5`；顶层及 6 个用例返回 `claude-sonnet-5-5`，`Case-03` 响应带可验证的同厂商单段前缀 `anthropic/claude-sonnet-5-5`（`scripts/check-release-evidence.mjs` 的 `isSameProviderModel` 仅允许匹配当前厂商的显式前缀，拒绝跨厂商混用或双段前缀）。
  - **DeepSeek**：请求 `deepseek-chat`，7 例实际响应均返回 `deepseek-flash`（`deepseek-chat` → `deepseek-flash`）。
  - **Gemini / Qwen**：未获得有效模型输出，仅列出请求型号。日志无法独立确认第三方网关内部路由。
- **路由口径**：混元、StepFun、Kimi、MiniMax、小米 MiMo 实际通过腾讯云 TokenHub（`https://tokenhub.tencentmaas.com/v1`）接入，按模型开发厂商分别计数。其中 Kimi、MiniMax、小米 MiMo 由调度脚本在子进程中改写对应地址变量并复用已授权的 `HUNYUAN_API_KEY`；小米 MiMo 日志中的 `via: "direct"` 表示自定义入口默认值，**不代表小米官方直连**。其余厂商使用项目既有环境变量，见[配置定义](../../src/agent/providers.ts)。
- **HTTP 403 阻断**：Gemini 账户分组无权限（`No permission to access group gemini-ultra号池`），Qwen 返回 `AccessDenied.Unpurchased`。两家各 7 项未获有效模型输出，全部保留在 84 分母中，无法据此评价模型能力。
- **历史归档隔离**：本次归档仅包含引擎修订 `93d9f89` 的 12 份日志，与历史 [`8a63201`](../8a63201/README.md)、[`b894c1d`](../b894c1d/README.md)、[`0780eaf`](../0780eaf/README.md) 及旧版 6 例 [`8b3455d`](../multi_model_matrix.md) 严格分离，绝不跨版本拼接或合并计数。
