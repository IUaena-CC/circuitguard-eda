# AI Agent 赛道终审记录

2026-12-19 · 本地候选版 · CLI、MCP、Sidecar 0.2.3 · 扩展 0.2.4

依据[赛事规则](https://oshwhub.com/activities/ai-hardware-tool-ecosystem)、[嘉立创活动页](https://activity.jlc-bbs.com/activity-detail/26120400562)和[官方 FAQ](https://oshwhub.com/article/article_lmhssouw)核对。项目已经具备本地演示和交付材料。新版仍在本机，未上传视频、未推送源码、未代为提交。活动页面列出的截止时间为 2027 年 2 月 12 日 23:59。

## 对照官方要求

| 项目 | 核对结果 | 证据及剩余工作 |
| --- | --- | --- |
| 赛道与大模型接入 | 有真实调用 | `agent` 模式使用模型选择工具。查看[小米 MiMo 日志](../benchmarks/b894c1d/first/xiaomi.json)中 Case-01B 的审查、计划、事务修复三次调用。离线复核与确定性演示脚本本身不调用模型。 |
| 开源交付和开发历史 | 公开仓库已核实，新版待同步 | GitHub 返回[仓库](https://github.com/IUaena-CC/circuitguard-eda)可见性为 public，默认分支 main。本地首个提交为 2026-12-05，有多日开发记录。参赛报名和项目审核状态没有从仓库推断。 |
| 中文文档、目标和至少三个运行案例 | 已核对 | [安装与命令](../README.md)、[八套工程和预期结果](ACCEPTANCE.md)、[0780eaf 八例归档](reports/cases-0780eaf.json)。可分别核验 Case-01 人工复核、01B 验证修复、04 无改动和 05A 回滚。 |
| 演示视频 | 已本地录制，待发布 | [成片分镜](DEMO_VIDEO_SCRIPT.md)与[小窗实测](PANEL_VERIFICATION.md)涵盖过压场景、真实运行、小窗实拍、异常回滚、完成情况和验证边界。附原始终端事件，可在候选包内打开 Replay.html 查看。 |
| 话题 | 已核对 | [README](../README.md) 和[视频简介](VIDEO_DESCRIPTION.txt)均含 #嘉立创EDA AI生态热身赛。上传时保留全文。 |
| 正式提交 | 待办 | 发布同一版本的源码、视频和扩展，核对公开访问后在活动页提交。报名、单人单项目与选定赛道信息由活动后台确认。 |

## 项目自设目标与风险

- **M5 真机通过**。在 `b894c1d` 上重新检查了原理图和 PCB 的可见内容、标记清除与零告警对照。见[真机记录](M5_VERIFICATION.md)。
- **A2 同版重测**。M5 修复后在同一测试源码 `b894c1d` 上重跑 12 家 × 7 例。首轮 70/84，10 家厂商各通过全部 7 例。Kimi 在 Case-01B 和 Case-03 中重试修复工具后通过，未另跑失败子集。Gemini 和 Qwen 各有 7 项 HTTP 403，仍计入分母。至少 10 家是项目自设目标。官方兼容性按同一作品版本、同一组样例中实测通过的开发厂商计数。[逐项证据](../benchmarks/b894c1d/README.md)
- **扩展交付**。专业版 4.1.123 已从 0.2.2 升至 0.2.4。Case-01B 临时副本通过五重验证，打开的工程 6 个文件哈希不变。DeepSeek 和智谱均返回只读结论，智谱调用门禁时未能打开原理图执行 ERC。PCB 交叉选择后的自动快查未确认。详见[小窗真机验收](PANEL_VERIFICATION.md)。
- **验证边界**。[本轮严格格式验证](reports/strict-b894c1d.json) 24 个文件零错误，仍有 19 条警告。项目未做实物制板、通电或量产可靠性验证。以上结果不等于赛事得分或官方审核结果。

## 本轮封版检查

- 12 份 JSON 均为 `b894c1d`，七个用例的编号与顺序一致。每家保留请求型号、实际记录的型号、工具调用和原始命令。[复现方式](../benchmarks/b894c1d/README.md)
- 本地成片 03:12。01:04 展示 MiMo 工具轨迹，01:32 起为 35 秒小窗实拍截图配音，02:31 展示逐厂商成绩，02:46 展示 HTTP 403。旧视频、旧版跑分与历史扩展画面独立标识。
- 最新扩展沿用 0.2.4。本次更新真机证据、安装指引与演示材料，没有改动模型调用或评分代码。

## 复核顺序

在对应 Git 工作区运行 `npm ci`、`npm run typecheck`、`npm run preflight`、`node scripts/check-release-evidence.mjs`。启动专业版并配置器件库后运行 `npm test` 和 `node scripts/demo-walkthrough.mjs --auto`。源码压缩包不含 Git 元数据，预检和完整演示需使用 Git 工作区。

需要独立复现模型调用时，先配置已授权的模型凭据，再运行 `node bin/circuitguard.mjs agent examples/01b_feedback_only --provider deepseek --fix --copy-to tmp/agent01`。请使用新的输出目录，模型服务可能计费。
