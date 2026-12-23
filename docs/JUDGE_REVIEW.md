# 0.2.5 封版包独立验收

2026-12-19/20 · 评委视角模拟验收 · 被检包 CircuitGuard-d189f59-RC.zip

原始候选包 SHA-256：92FB2B368550377CADAEB31C6043C0121A5B08CAAD4BE807CADCCC25F79C5FA9。独立解压至系统临时目录，开始时无 Git、node_modules 或 .env。Windows、Node.js 24.15.0，已安装嘉立创 EDA 专业版 4.1.123（HALF_OFFLINE，既有器件库）。扩展在既有 EDA 用户配置中重新导入原包，未清空用户配置。验收是项目内部模拟，赛事官方尚未审核。

> 该报告记录前一候选包 `d189f59` 的独立模拟验收（保留历史边界）。后续实证同步记录：
> - **2026-12-20**：追加完成 [M1–M4 独立量化](QUANTITATIVE_VALIDATION.md)、[A1 多宿主原生复验](HOST_INTEGRATION_025.md)（12/12 工具与两宿主闭环，作为历史独立复验保留），并修复 M2 电压参数语义、未知识别及条件性 FT 引脚问题。
> - **2026-12-22（`93d9f89` 同步）**：完成 M4 Case-02 微线段标准化与严格全板对照（Case-02 87/87、Case-03 98/98、14/14 VBUS 目标与去耦定位、最大误差 0.0042 mm，`4.1.123` 实测确认，见 [M4 专项报告](M4_MICRO_TRACE.md) 与 [strict-93d9f89.json](reports/strict-93d9f89.json)）以及 12 家 × 7 例多模型同版全量重跑（预备超时中断未计分，正式调度 12/12 一次完成，70/84、10 家全过、Gemini/Qwen 各 7 项 HTTP 403，小米 MiMo `Case-03` 同轮工具异常重试恢复，见 [93d9f89 归档](../benchmarks/93d9f89/README.md)）。
> - **最新 0.2.5 全新真机实录同步（基于 `ae64a5b` / `89387b4`）**：采用 9 份全新真机录屏 19 段按序精剪（总时长 `04:27` / `266.700 s`、`5334` 帧、`38` 条底部单行中文字幕，静音无合成旁白/假动画，零复用此前 `93d9f89` 画面），包含 `00:00` EDA `4.1.123` Case-01 `70.20s` 原生实录（`quick_audit_highlight` + 新导出非空双 PNG 与 HTML/JSON/MD，2 Critical，前 `37.45s` 路径框深色遮罩）、`01:10` 无弹窗 HTML 报告、`01:18` Case-03 隔离副本真实 `52.52s` 五门禁修复与有界补布源码/4 项回归（`FIXED_VERIFIED`、Critical `3→0`、飞线 `0`、C3 `~2.17 mm`、越界 `0`、原样未变；原版无轮次字段不宣称触发重试）及 `01:52` Case-03 真实前后 PCB/原理图对比、`02:16` M4 两板原生复验（Case-02 `87/87`、Case-03 `98/98`、最大 `0.0042 mm`）及 Case-05A 45 mil 冲突回滚（`ROLLBACK_SAFE`，逐字节恢复、Pin-Net 差异 `0`）、`02:47` Codex CLI 与 `03:17` Antigravity Neon High 三工具只读 MCP 实测（均 `3/3 协议成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致`，本次只读不计为新五门禁）与 `03:49` 终端实跑 `89387b4` 校验（原 `60/84` → 选定 `67/84` → 最终 `70/84`、10 家 7/7、两家 403）及 M1–M5 / 2026-12-20 A1 / `199/188` 回归核对，详见 [DEMO_RECORDING_025.md](DEMO_RECORDING_025.md) 与 [DEMO_VIDEO_SCRIPT.md](DEMO_VIDEO_SCRIPT.md)；此前 `93d9f89` 的 `03:42` 与 `03:05` 合成旁白视频退为历史存档，最终仅保留实际成片。
> - **2026-12-23（`89387b4` 有界原生布线加固与最新 A2 同步）**：合入有界原生布线重试与可复现 LF 扩展打包，归档最新严格校验 [strict-89387b4.json](reports/strict-89387b4.json)（8 工程 24 文件 0 错误 19 警告）与 `89387b4` 12 家 × 7 例多模型实证（原始 12 家调度 `60/84` / 8 家完整；智谱原网关 7 次 HTTP 503，经已配置 TokenHub 完整七例 `7/7` 整套替换后选定首轮 `67/84`；Anthropic 定向复测第 1 轮 `2/3`、第 2 轮三例整体 `3/3` 累计 `7/7`；最终 `70/84` / 10 家完整，Gemini 与 Qwen 各 7 项 HTTP 403 计入分母；详见 [89387b4 归档](../benchmarks/89387b4/README.md)、[selection.json](../benchmarks/89387b4/attempts/selection.json) 与 [独立终审记录](FINAL_JUDGE_ACCEPTANCE.md)）。当前未推送，公开发布待用户。

## 从零复验结果

| 项目 | 实测 |
| --- | --- |
| npm ci、类型检查 | 通过；源码无本机凭据 |
| 三例离线电气审查 | Case-01 检出过压与电容耐压 2 Critical；Case-04 0 Critical/Warning/Info；Case-05B 1 Info，保留 UNKNOWN |
| 严格校验 | 8 工程、24 文件，0 错误、19 警告 |
| 八例一致性、修复和回滚 | 8/8；01B、02、03 五关通过，01C 被编辑器拒绝，05A 回滚字节一致且 Pin-Net 变化 0。[原始结果](reports/cases-d189f59.json) |
| 小窗无密钥 | 实际导入 0.2.5；本机服务无就绪模型与开放平台密钥，仍成功体检、双画布定位、PCB U3 快查、试修预演与隔离修复。报价缺密钥有明确提示。 |
| 小窗隔离试修 | 37 秒 FIXED_VERIFIED，原工程 SHA-256 快照一致。 |
| 模型核心 | 在独立解压目录用进程级本机授权 DeepSeek 凭据（未复制 .env）真实只读调用，2 轮，6340 tokens，AUDIT_COMPLETE，run_electrical_audit 成功，byteIdentical=true。[摘要](reports/judge-agent-d189f59.json) |
| 模型归档（历史 `d189f59` 验收时点） | 当时核验历史 `8a63201` 12 家 × 7，70/84，10 家完整通过（Gemini/Qwen 403，历史 xAI 进程异常后完整重跑）。当前最新已同步至 [`89387b4`](../benchmarks/89387b4/README.md)（原始首轮 60/84 / 8 家完整、智谱经 TokenHub 整套 7/7 替换后选定首轮 67/84、Anthropic 两轮定向复测 2/3 → 3/3 后最终 70/84 / 10 家完整，Gemini/Qwen 403 计入分母；历史录像基线 `93d9f89` 与历史 `8a63201` 分别独立保留不混计）。 |

[导入扩展](assets/judge025/jinstall.png) · [体检](assets/judge025/jaudit.png) · [PCB 定位](assets/judge025/jpcb.png) · [无凭据询价提示](assets/judge025/jnoquote.png) · [离线器件快查](assets/judge025/jlookup.png) · [五关通过](assets/judge025/jgates.png)

## 发现并修复

- 原版 ZIP 的预检依赖 git ls-files，失败会中断完整演示。已支持无 Git 的源码归档扫描，并新增当前证据及严格报告校验，区分 Git 版本历史和解包证据。
- 扩展手册曾提供 0.2.4 文件名。已统一为 0.2.5，明确 ZIP 路径、安装依赖、需 EDA 或凭据的功能。
- Sidecar 默认回环监听。新增非回环监听的 token 要求、opaque origin（如 null）认证要求及回环 Host 校验；无 Origin 的嘉立创宿主连接仍通过本机真机复验。
- 原版无模型配置仍显示可选模型。修复无就绪模型的提示与请求保护，最终重新安装的 0.2.5 真机在无模型配置时禁用 AI 发送，预演仍成功。[截图](assets/judge025/jnomodel.png)。
- 原片未显示异常回滚。当时 `d189f59` 修订补入八例结果及历史模型归档核验终端记录（历史成片 03:05，现已退为历史存档，不再作为当前成片；当前最新实录见 [DEMO_RECORDING_025.md](DEMO_RECORDING_025.md)）。
- 旧版证据、M1–M4 尚未建立独立统计的量化目标、A1 历史宿主结果均标明范围。保留逐例可复现证据。

## 官方提交边界

根据[嘉立创活动页](https://activity.jlc-bbs.com/activity-detail/26120400562)及[赛事 FAQ](https://oshwhub.com/article/article_lmhssouw)，作品需要公开源码、中文文档、验收表、可运行案例和包含真实操作与异常处理的演示视频，并保留统一话题。新版候选包已在本地准备，正式参赛仍待公开源码、视频与报名提交。活动页面时区显示不同，具体截止时刻以提交页面为准。

当时 `d189f59` 验收采用历史 `8a63201` 引擎同版七例；后续合入 M2 电气参数修复与 `93d9f89` Case-02 冗余微线段标准化后，完成 `93d9f89`（历史录像基线归档）重跑；2026-12-23 合入 `89387b4` 有界原生布线重试后，已在最新引擎 `89387b4` 上完成 12 家 × 7 例实测归档（原始 12 家调度 60/84 / 8 家完整；智谱原网关 7 次 HTTP 503 经已配置 TokenHub 整套 7/7 替换后选定首轮 67/84；Anthropic 定向复测第 1 轮 2/3、第 2 轮三例整体 3/3 累计 7/7；最终 70/84 / 10 家完整，Gemini/Qwen 各 7 项 HTTP 403 计入分母；详见 [89387b4 归档](../benchmarks/89387b4/README.md) 与 [selection.json](../benchmarks/89387b4/attempts/selection.json)，历史 `93d9f89` 与 `8a63201` 单独保留），并同步 [strict-89387b4.json](reports/strict-89387b4.json)（24/24、0 错误 19 警告）。

独立复验采用已装好的桌面 EDA 与器件库，尚未在另一台全新操作系统上验证 EDA 安装器。

阶段性历史回归记录：历史 `d189f59` 验收修订后全量 141/141、离线 130/130；`93d9f89` 阶段全量 191/191、独立解包离线 180/180；`89387b4` 引擎修复后、归档工具新增测试前全量 197/197（Case-03 连续 3/3 五门禁全通过）、独立源码 ZIP 离线 186/186（同前），归档工具专项 31/31；最终全量 199/199、独立 ZIP 离线 188/188，零失败、零跳过。类型检查及 ZIP 预检通过。历史实装 0.2.5 扩展包 SHA-256 为 `8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF`，当前可复现包 SHA-256 为 `7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`，两者仅文本换行格式不同，已独立重建验证 SHA 相同（[复现证据](reports/eext-repro-evidence.json)）。当前 `04:27` 参赛演示视频为 `ae64a5b` / `89387b4` 全新 9 份真机连续录屏精剪（静音底部单行中文字幕、无合成旁白/假动画、零复用旧画面；涵盖 Case-01 高亮、Case-03 隔离五门禁修复与前后对比、M4+Case-05A 回滚、两宿主只读 MCP 均 `3/3 协议成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致` 与 `89387b4` `60/84→67/84→70/84` 实跑核验，详见 [DEMO_RECORDING_025.md](DEMO_RECORDING_025.md) 与 [DEMO_VIDEO_SCRIPT.md](DEMO_VIDEO_SCRIPT.md)），此前 `93d9f89` 的 `03:42` 与 `03:05` 合成旁白演示视频退为历史存档，最终交付仅保留实际成片。当前尚未推送，公开发布待用户。[重新导入](assets/judge025/jinstall-final.png)。
