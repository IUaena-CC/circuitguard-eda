# AI Agent 赛道终审记录

2026-12-22（同步 `93d9f89` 实证，延续 2026-12-20 终审边界） · 本地候选版 · CLI、MCP、Sidecar、扩展 0.2.5

依据[赛事规则](https://oshwhub.com/activities/ai-hardware-tool-ecosystem)、[嘉立创活动页](https://activity.jlc-bbs.com/activity-detail/26120400562)和[官方 FAQ](https://oshwhub.com/article/article_lmhssouw)核对。项目已经具备本地演示和交付材料。新版仍在本机，未上传视频、未推送源码、未代为提交。官方赛事页面列出的提交日期为 2027 年 2 月 12 日，具体时刻以提交页面为准。

## 对照官方要求

| 项目 | 核对结果 | 证据及剩余工作 |
| --- | --- | --- |
| 赛道与大模型接入 | 有真实调用 | `agent` 模式使用模型选择工具。查看最新 `93d9f89` [小米 MiMo 日志](../benchmarks/93d9f89/first/xiaomi.json)中 Case-01B 的审查、计划、事务修复三次调用（4 轮、8625 tokens、`FIXED_VERIFIED`）。离线复核与确定性演示脚本本身不调用模型。 |
| 开源交付和开发历史 | 公开仓库已核实，新版待同步 | GitHub 返回[仓库](https://github.com/IUaena-CC/circuitguard-eda)可见性为 public，默认分支 main。本地首个提交为 2026-12-05，有多日开发记录。参赛报名和项目审核状态没有从仓库推断。 |
| 中文文档、目标和至少三个运行案例 | 已核对 | [安装与命令](../README.md)、[八套工程和预期结果](ACCEPTANCE.md)、[0.2.5 独立解包八例复验](reports/cases-d189f59.json)。可分别核验 Case-01 人工复核、01B 验证修复、04 无改动和 05A 回滚。 |
| 演示视频 | 已完成实录与字幕，待发布 | [最新实录记录](DEMO_RECORDING_025.md)、[成片分镜](DEMO_VIDEO_SCRIPT.md)与[视频简介](VIDEO_DESCRIPTION.txt)采用 6 个真实录屏场次按序精剪、静音配克制中文字幕、无合成旁白/假动画，总时长 `03:42`：含 `00:00` EDA `4.1.123` Case-01 69.5 秒原生窗口实录（`0.2.5` 扩展小窗在线、`quick_audit_highlight`、2 Critical、新导出非空双 PNG + HTML/JSON/MD）、`01:10` 新生成 HTML 报告、`01:18` M4 两板原生复验（Case-02 `87/87`、Case-03 `98/98`、最大 `0.0042 mm`）及 Case-05A 45 mil 冲突回滚（`ROLLBACK_SAFE`，逐字节恢复、Pin-Net 差异 0）、`01:48` Codex CLI 首次审批被拒后三工具只读 MCP 实测成功（11 器件 / 6 网络 / 1 Critical / 0 Warning / 预演 1 项 / 不改图）、`02:28` Antigravity Neon High 只读实测（`3/3 工具成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致`）以及 `03:05` 终端实跑 `check-release-evidence` 复核 `93d9f89`（70/84、10 家 7/7、两家 403）与 M1–M5 / 2026-12-20 A1 完整五门禁两宿主归档回看（本次只读实测不计为新五门禁）。最终仅保留本次实际成片；此前 `03:05` 合成旁白视频及 B 站 `02:18` 视频退为历史存档。 |
| 话题 | 已核对 | [README](../README.md) 和[视频简介](VIDEO_DESCRIPTION.txt)均含 #嘉立创EDA AI生态热身赛。上传时保留全文。 |
| 正式提交 | 待办 | 发布同一版本的源码、视频和扩展，核对公开访问后在活动页提交。报名、单人单项目与选定赛道信息由活动后台确认。 |

## 项目自设目标与风险

- **M5 真机通过**。在 `b894c1d` 上重新检查了原理图和 PCB 的可见内容、标记清除与零告警对照。见[真机记录](M5_VERIFICATION.md)。
- **A2 最新同版实测（`93d9f89`）**。0.2.5 引擎在最新同版引擎 `93d9f89` 上完成 12 家 × 7 例全量重跑。正式调度前一次预备运行因 EDA 就绪超时中断（[interrupted-preflight.log](../benchmarks/93d9f89/attempts/interrupted-preflight.log)），未计入成绩；正式全量调度 12/12 厂商一次完成（无 xAI 单独重跑；见[调度清单](../benchmarks/93d9f89/attempts/scheduler-manifest.json)），归档 70/84、10 家首轮各通过全部 7 例，Gemini 和 Qwen 各有 7 项 HTTP 403 计入分母。实测细节如实记录：Anthropic `Case-03` 响应带可验证的厂商前缀 `anthropic/claude-sonnet-5-5`（其余 6 例为 `claude-sonnet-5-5`）；DeepSeek 请求 `deepseek-chat`、实际返回 `deepseek-flash`；小米 MiMo `Case-03` 第 3 轮 `apply_atomic_autofix` 出现工具异常（`isError: true`）并于第 4 轮同轮重试恢复为 `FIXED_VERIFIED`。至少 10 家是项目自设目标。官方兼容性按同一作品版本、同一组样例中实测通过的开发厂商计数。[93d9f89 逐项证据](../benchmarks/93d9f89/README.md)；历史 [`8a63201`](../benchmarks/8a63201/README.md)（含旧版 xAI 异常重跑）单独保留不混计。
- **扩展交付**。已完成 0.2.5 安装、关闭重开、5 次独立窗口冷启动、PCB 点击联动、只读审计取消和独立副本五门禁。智谱 ERC 正常执行，缺陷板语义门禁正确失败。当前重新构建的 0.2.5 扩展使用 LF 规范化打包，SHA-256 `7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`，与旧实装条目规范化后一致。[实测](STABILITY_025.md)。
- **验证边界**。[本轮严格格式验证](reports/strict-93d9f89.json) 8 工程 24 个文件零错误，仍有 19 条警告。M1–M4 已完成独立量化；M1 连通关系 241/241，M2 参数 46/46 与 UNKNOWN 8/8，M3 10/10 去重复高危实例与洁净板无误报（严格根场景 9/9、8 类缺陷规则），M4 实现 14/14 VBUS 目标线段与去耦目标定位、最大误差 0.0042 mm、两板全板 ID 严格一致（Case-02 87/87、Case-03 98/98），微线段根因与阈值经 4.1.123 原生实测确认，[专项报告](M4_MICRO_TRACE.md)。A1 的 12 工具及 Codex CLI、Antigravity CLI 两原生宿主闭环保留 2026-12-20 独立复验归档。详见 [M1–M4 报告](QUANTITATIVE_VALIDATION.md) 与 [A1 报告](HOST_INTEGRATION_025.md)。项目未做实物制板、通电或量产可靠性验证。以上结果不等于赛事得分或官方审核结果。

## 本轮封版检查

- 12 份首轮 JSON（`benchmarks/93d9f89/first/*.json`）与 12 份调度记录（`benchmarks/93d9f89/attempts/*.json`）均为 `93d9f89`，七个用例的编号与顺序一致。每家保留请求型号、实际记录的型号（含 Anthropic `Case-03` 厂商前缀与 DeepSeek 请求/返回区别）、路由、工具调用（含小米 MiMo `Case-03` 同轮重试恢复）和原始命令，预备超时中断日志单独保留未计分。[复现方式](../benchmarks/93d9f89/README.md)
- 最新参赛实录采用真实多窗口连续录屏分段拼接、静音配克制中文字幕（无合成旁白、无假动画），总时长 `03:42`、Antigravity Neon High 只读实测 `3/3 工具成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致`（详见[最新实录记录](DEMO_RECORDING_025.md)与[成片分镜](DEMO_VIDEO_SCRIPT.md)）；本次只读 MCP 实测与 2026-12-20 A1 完整五门禁两宿主归档严格区分，旧 `03:05` 合成旁白视频与 B 站 `02:18` 视频退为历史存档，最终仅保留实际成片。本轮全量测试 191/191、独立解包离线 180/180（零失败、零跳过）。
- 0.2.5 修复 ERC 隔离、宿主联动、启动及只读取消；后续补充 M2 电气参数语义、M4 Case-02 微线段标准化（`93d9f89`）、独立量化脚本与 12 家模型重跑。0.2.5 扩展重新构建采用 LF 规范化，SHA-256 `7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`，与旧实装条目规范化后一致，以可复现的 `0.2.5` 扩展安装包并配合本次最新真实录屏成片交付。

## 复核顺序

在候选 ZIP 解压目录或 Git 工作区依次运行 `npm ci`、`npm run typecheck`、`npm run preflight`、`node scripts/check-release-evidence.mjs`（默认核验 `93d9f89`；核验历史归档加 `--revision 8a63201` 或 `--revision 0780eaf`）、`npm run test:offline`，以及三例无密钥离线审计（`node bin/circuitguard.mjs audit examples/01_ldo_dcdc_overvoltage --json`、`examples/04_clean_reference_board`、`examples/05b_unknown_part_offline`）。ZIP 不含 `.git`、`.env`；预检已支持 ZIP 并在独立解压目录通过。本轮独立 ZIP 解包实测 `npm ci`、类型检查、无 Git 预检及 180/180 离线测试通过；当前 `93d9f89` 严格校验 24/24 通过（[strict-93d9f89.json](reports/strict-93d9f89.json)）。启动专业版并配置器件库后运行 `npm test` 和 `node scripts/demo-walkthrough.mjs --auto`。

需要独立复现模型调用时，先配置已授权的模型凭据，再运行 `node bin/circuitguard.mjs agent examples/01b_feedback_only --provider deepseek --fix --copy-to tmp/agent01`。请使用新的输出目录，模型服务可能计费。

独立验收的实验设置、证据与剩余提交事项见[评委复验记录](JUDGE_REVIEW.md)。
