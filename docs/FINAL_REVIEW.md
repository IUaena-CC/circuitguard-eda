# AI Agent 赛道终审记录

2026-12-20 · 本地候选版 · CLI、MCP、Sidecar、扩展 0.2.5

依据[赛事规则](https://oshwhub.com/activities/ai-hardware-tool-ecosystem)、[嘉立创活动页](https://activity.jlc-bbs.com/activity-detail/26120400562)和[官方 FAQ](https://oshwhub.com/article/article_lmhssouw)核对。项目已经具备本地演示和交付材料。新版仍在本机，未上传视频、未推送源码、未代为提交。官方赛事页面列出的提交日期为 2027 年 2 月 12 日，具体时刻以提交页面为准。

## 对照官方要求

| 项目 | 核对结果 | 证据及剩余工作 |
| --- | --- | --- |
| 赛道与大模型接入 | 有真实调用 | `agent` 模式使用模型选择工具。查看[小米 MiMo 日志](../benchmarks/8a63201/first/xiaomi.json)中 Case-01B 的审查、计划、事务修复三次调用。离线复核与确定性演示脚本本身不调用模型。 |
| 开源交付和开发历史 | 公开仓库已核实，新版待同步 | GitHub 返回[仓库](https://github.com/IUaena-CC/circuitguard-eda)可见性为 public，默认分支 main。本地首个提交为 2026-12-05，有多日开发记录。参赛报名和项目审核状态没有从仓库推断。 |
| 中文文档、目标和至少三个运行案例 | 已核对 | [安装与命令](../README.md)、[八套工程和预期结果](ACCEPTANCE.md)、[0.2.5 独立解包八例复验](reports/cases-d189f59.json)。可分别核验 Case-01 人工复核、01B 验证修复、04 无改动和 05A 回滚。 |
| 演示视频 | 已本地录制，待发布 | [成片分镜](DEMO_VIDEO_SCRIPT.md)和[小窗实测](STABILITY_025.md)涵盖连续操作、隔离修复、异常回滚及模型实测核验。02:36 后追加独立解包验收终端记录。 |
| 话题 | 已核对 | [README](../README.md) 和[视频简介](VIDEO_DESCRIPTION.txt)均含 #嘉立创EDA AI生态热身赛。上传时保留全文。 |
| 正式提交 | 待办 | 发布同一版本的源码、视频和扩展，核对公开访问后在活动页提交。报名、单人单项目与选定赛道信息由活动后台确认。 |

## 项目自设目标与风险

- **M5 真机通过**。在 `b894c1d` 上重新检查了原理图和 PCB 的可见内容、标记清除与零告警对照。见[真机记录](M5_VERIFICATION.md)。
- **A2 历史同版重测**。0.2.5 引擎此前在同一测试源码 `8a63201` 上重跑 12 家 × 7 例。完整归档 70/84，10 家厂商各通过全部 7 例。xAI 首次进程异常退出后单独完整重跑七例并归档，完整重跑的结果计入归档 70/84，异常退出的不完整运行未计入。Gemini 和 Qwen 各有 7 项 HTTP 403，仍计入分母。至少 10 家是项目自设目标。官方兼容性按同一作品版本、同一组样例中实测通过的开发厂商计数。[逐项证据](../benchmarks/8a63201/README.md)
- **扩展交付**。已完成 0.2.5 安装、关闭重开、5 次独立窗口冷启动、PCB 点击联动、只读审计取消和独立副本五门禁。智谱 ERC 正常执行，缺陷板语义门禁正确失败。[实测](STABILITY_025.md)。
- **验证边界**。[本轮严格格式验证](reports/strict-93d9f89.json) 24 个文件零错误，仍有 19 条警告。M1–M4 已完成独立量化；M1 连通关系 241/241，M2 参数 46/46 与 UNKNOWN 8/8，M3 10/10 去重复高危实例与洁净板无误报（严格根场景 9/9、8 类缺陷规则），M4 目标定位与最大误差 0.0042 mm；全板 ID 严格一致（Case-02 87/87、Case-03 98/98），微线段根因经 4.1.123 原生创建阈值与等价性实测确认，[专项报告](M4_MICRO_TRACE.md)。A1 的 12 工具及 Codex CLI、Antigravity CLI 两原生宿主闭环均复测通过。详见 [M1–M4 报告](QUANTITATIVE_VALIDATION.md) 与 [A1 报告](HOST_INTEGRATION_025.md)。12 厂商模型归档对应此前 `8a63201`，本轮 M2 修复后未重新发起全矩阵。项目未做实物制板、通电或量产可靠性验证。以上结果不等于赛事得分或官方审核结果。

## 本轮封版检查

- 12 份 JSON 均为 `8a63201`，七个用例的编号与顺序一致。每家保留请求型号、实际记录的型号、工具调用和原始命令。[复现方式](../benchmarks/8a63201/README.md)
- 本地成片 03:05，采用连续原始 EDA 实录和中文神经网络合成旁白。本轮全量 175/175、独立解包离线 164/164（零失败、零跳过），类型检查与预检通过。
- 0.2.5 修复 ERC 隔离、宿主联动、启动及只读取消。本轮补充电气参数语义、型号匹配边界和独立量化脚本。扩展重新构建的 SHA-256 与上轮实装的 0.2.5 一致，因此沿用原 03:05 成片与已验证安装包。

## 复核顺序

在候选 ZIP 解压目录或 Git 工作区运行 `npm ci`、`npm run typecheck`、`npm run preflight`、`node scripts/check-release-evidence.mjs`。ZIP 不含 `.git`、`.env`；预检已支持 ZIP 并在独立解压目录通过。本轮独立 ZIP 解包实测 `npm ci`、类型检查、无 Git 预检及 164/164 离线测试通过，工作区严格校验 24/24 通过。启动专业版并配置器件库后运行 `npm test` 和 `node scripts/demo-walkthrough.mjs --auto`。

需要独立复现模型调用时，先配置已授权的模型凭据，再运行 `node bin/circuitguard.mjs agent examples/01b_feedback_only --provider deepseek --fix --copy-to tmp/agent01`。请使用新的输出目录，模型服务可能计费。

独立验收的实验设置、证据与剩余提交事项见[评委复验记录](JUDGE_REVIEW.md)。
