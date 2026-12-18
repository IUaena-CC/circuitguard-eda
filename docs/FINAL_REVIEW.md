# AI Agent 赛道终审记录

2026-12-18 · 本地候选版 · CLI、MCP、Sidecar 0.2.3 · 扩展 0.2.4

依据[嘉立创活动页](https://activity.jlc-bbs.com/activity-detail/26120400562)和[官方 FAQ](https://oshwhub.com/article/article_lmhssouw)核对。项目已经具备本地演示和交付材料。新版仍在本机，未上传视频、未推送源码、未代为提交。活动页面列出的截止时间为 2027 年 2 月 12 日 23:59。

## 对照官方要求

| 项目 | 核对结果 | 证据及剩余工作 |
| --- | --- | --- |
| 赛道与大模型接入 | 有真实调用 | `agent` 模式使用模型选择工具。查看[小米 MiMo 日志](../benchmarks/0780eaf/first/xiaomi.json)中 Case-01B 的审查、计划、事务修复三次调用。离线复核与确定性演示脚本本身不调用模型。 |
| 开源交付和开发历史 | 公开仓库已核实，新版待同步 | GitHub 返回[仓库](https://github.com/IUaena-CC/circuitguard-eda)可见性为 public，默认分支 main。本地首个提交为 2026-12-05，有多日开发记录。参赛报名和项目审核状态没有从仓库推断。 |
| 中文文档、目标和至少三个运行案例 | 已核对 | [安装与命令](../README.md)、[八套工程和预期结果](ACCEPTANCE.md)、[逐例结果](reports/cases-0780eaf.json)。可分别核验 Case-01 人工复核、01B 验证修复、04 无改动和 05A 回滚。 |
| 演示视频 | 已本地录制，待发布 | [成片分镜](DEMO_VIDEO_SCRIPT.md)涵盖过压场景、真实运行、异常回滚、完成情况和验证边界。附原始终端事件，可在候选包内打开 Replay.html 查看。 |
| 话题 | 已核对 | [README](../README.md) 和[视频简介](VIDEO_DESCRIPTION.txt)均含 #嘉立创EDA AI生态热身赛。上传时保留全文。 |
| 正式提交 | 待办 | 发布同一版本的源码、视频和扩展，核对公开访问后在活动页提交。报名、单人单项目与选定赛道信息由活动后台确认。 |

## 项目自设目标与风险

- **M5 部分通过**。本次 Case-01 真机运行报告返回原理图和 PCB 各 5 个标记，能导出 Markdown、JSON 和 PCB 局部截图。原理图 PNG 仅见空白网格。独立副本重复导出仍得到相同文件，SHA-256 为 `ffcd78369b96679a50ddf0aaf9c18353418082f97efb4c0dc2147d9ec0e0197d`。自动测试没有判断画面内容。提交前建议检查 `src/report/audit-report.ts` 的视口定位和截图时机，再对照元件与标记人工验图。成片未使用空白图。
- **A2 累计达标**。至少十家完整通过是本项目自设目标。按开发厂商去重，12 家首轮 47/84，复测后 70/84，其中 2 家首轮全过，8 家复测补齐。Gemini 与 Qwen 的 14 项 HTTP 403 仍计入分母。未重跑收费请求，主程序、样例和基准运行器相对 `0780eaf` 保持一致。[逐厂商证据](../benchmarks/0780eaf/README.md)
- **扩展交付**。安装包清单、导入提示和构建名均为 0.2.4。包内首关标签已改为严格格式校验。验证覆盖打包与模拟宿主交互，未在用户的 EDA 配置中安装新版扩展。历史小窗截图和历史 A1 报告不作为本次新版 GUI 实拍。
- **验证边界**。严格格式验证 24 个文件零错误，仍有 19 条警告。项目未做实物制板、通电或量产可靠性验证。以上结果不等于赛事得分或官方审核结果。

## 复核顺序

在对应 Git 工作区运行 `npm ci`、`npm run typecheck`、`npm run preflight`、`node scripts/check-release-evidence.mjs`。启动专业版并配置器件库后运行 `npm test` 和 `node scripts/demo-walkthrough.mjs --auto`。源码压缩包不含 Git 元数据，预检和完整演示需使用 Git 工作区。

需要独立复现模型调用时，先配置已授权的模型凭据，再运行 `node bin/circuitguard.mjs agent examples/01b_feedback_only --provider deepseek --fix --copy-to tmp/agent01`。请使用新的输出目录，模型服务可能计费。
