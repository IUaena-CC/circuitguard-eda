# CircuitGuard 多模型实测 · 8a63201

2026-12-19 · Windows · Node.js 24.15.0 · 嘉立创 EDA 专业版 4.1.123 · 0.2.5 引擎稳定性修复后重新运行

**首轮通过 70/84，未另行复测。按模型开发厂商去重，10 家通过全部 7 个场景。Gemini 和 Qwen 各有 7 项被 HTTP 403 拒绝，全部计入分母。**

| 开发厂商 | 参数 ID | 模型标识 | 首轮 | 复测 | 累计 |
| --- | --- | --- | ---: | ---: | ---: |
| Anthropic | `anthropic` | `claude-sonnet-5-5` | [7/7](first/anthropic.json) | 无需复测 | 7/7 |
| DeepSeek | `deepseek` | `deepseek-chat` → `deepseek-flash` | [7/7](first/deepseek.json) | 无需复测 | 7/7 |
| Google | `gemini` | `gemini-4-carbon`（仅请求） | [0/7](first/gemini.json) | HTTP 403 | 0/7 |
| Tencent Hunyuan | `hunyuan` | `hy4` | [7/7](first/hunyuan.json) | 无需复测 | 7/7 |
| Moonshot Kimi | `kimi` | `kimi-k3.1-pro-highspeed` | [7/7](first/kimi.json) | 无需复测 | 7/7 |
| MiniMax | `minimax` | `minimax-m4` | [7/7](first/minimax.json) | 无需复测 | 7/7 |
| OpenAI | `openai` | `gpt-6.2-sol` | [7/7](first/openai.json) | 无需复测 | 7/7 |
| Alibaba Qwen | `qwen` | `qwen4-max`（仅请求） | [0/7](first/qwen.json) | HTTP 403 | 0/7 |
| StepFun | `stepfun` | `step-5` | [7/7](first/stepfun.json) | 无需复测 | 7/7 |
| xAI Grok | `xai` | `grok-4.7` | [7/7](first/xai.json) | 无需复测 | 7/7 |
| 小米 MiMo | `xiaomi` | `mimo-v2.6-pro` | [7/7](first/xiaomi.json) | 无需复测 | 7/7 |
| Zhipu GLM | `zhipu` | `glm-5.4` | [7/7](first/zhipu.json) | 无需复测 | 7/7 |

xAI 的首次进程以 3221226505 退出且无完整日志；重新完整运行七例后归档。其余厂商一次完整运行。

## 统一输入和通过条件

每家在独立工程副本上依次执行下列七例。模型通过工具完成任务。脚本核对实际工具调用、返回状态、修后电气审查及相应的文件、网表和回滚证据。Case-01C 只参加八例本地验收。

| 场景 | 预期结果 |
| --- | --- |
| 01 反馈过压与电容耐压不足 | MANUAL_REVIEW_REQUIRED，保留原 100 µF 电容和源文件 |
| 01B 单独调反馈 | FIXED_VERIFIED，五项检查通过，输出约 3.30 V |
| 02 Type-C、I²C、供电走线 | FIXED_VERIFIED，补齐电阻并修复供电布线 |
| 03 电平、PMOS 与去耦 | FIXED_VERIFIED，修复接口、方向和去耦位置 |
| 04 对照板 | NO_CHANGES_NEEDED，文件和引脚连接不变 |
| 05A 强制 45 mil | ROLLBACK_SAFE，拒绝违规结果并逐字节恢复 |
| 05B 未知器件 | AUDIT_COMPLETE，保留 PART_SPEC_UNKNOWN，不写入 |

[输入工程目录与复现预期](../../docs/ACCEPTANCE.md) · [逐例断言](../run_multi_model_bench.mjs) · [归档校验器](../../scripts/check-release-evidence.mjs)

## 复核与复现

在包含这份归档的 Git 工作区安装依赖。前三条检查命令均不发起模型请求。

```sh
npm ci
node scripts/check-release-evidence.mjs --revision 8a63201
node scripts/check-release-evidence.mjs --revision 0780eaf
node scripts/bench-release.mjs
```

启动 EDA 专业版并准备器件库和模型服务凭据。以下命令会调用模型并可能计费。将 `xiaomi` 换成表中参数 ID 可重跑对应厂商。全量命令覆盖 12 家，通常无需再执行单厂商命令。

```sh
node scripts/bench-release.mjs --provider xiaomi --run
node scripts/bench-release.mjs --run
```

复现脚本采用两路并行，每次新建 `tmp/bench-release-first-*/`，日志位于其下的 `<id>/logs/<id>.json`。若需要重测失败子集，将首轮日志按 ID 放入同一目录，先用 `node scripts/bench-release.mjs --provider <id> --retest-from <目录>` 预览，再加 `--run`。首轮全过或全程 403 的厂商会跳过。各原始 JSON 的 `command` 记录底层命令，复现时请用调度脚本隔离输出并设置接入路径。

- 本轮沿用上一轮的请求型号和接入配置。EDA 任务最多两路并行。xAI 单独重新运行。首轮指每家首次完整执行七例，包含基准运行器内置的瞬时错误重试。分母始终为 84。
- 模型栏以服务响应或配置回退值为准，两者不同时列出请求名 → 返回名。没有 API 响应的厂商只列请求名。日志无法独立确认第三方网关内部路由。
- 混元、StepFun、Kimi、MiniMax、小米 MiMo 实际通过腾讯云 TokenHub 接入，按开发厂商计数。Kimi、MiniMax、MiMo 使用 `HUNYUAN_BASE_URL=https://tokenhub.tencentmaas.com/v1` 与该端点已授权的 `HUNYUAN_API_KEY`，仅在子进程中改写配对变量。MiMo 的 `via=direct` 表示自定义入口的默认值，不代表小米官方直连。其余型号使用项目既有环境变量，见[配置定义](../../src/agent/providers.ts)。
- Gemini 账户分组无权限，Qwen 返回 `AccessDenied.Unpurchased`。这两家未获得有效模型输出，无法评价模型能力。
- 版本号按 `src`、`bin`、`examples` 和基准运行器、证据规则的最近提交计算。旧版 [b894c1d](../b894c1d/README.md)、[0780eaf](../0780eaf/README.md) 和 [8b3455d](../multi_model_matrix.md) 不计入本次结果。

通过用例中的工具调用错误及同轮恢复：hunyuan Case-03、hunyuan Case-05A。
