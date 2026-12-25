# AI Agent 赛道终审记录

2026-12-25（同步 `6fae197` 封版覆盖安装后小窗在线补验；延续 2026-12-23 `89387b4` 引擎实证与严格校验及 2026-12-20 终审边界） · 本地候选版 · CLI、MCP、Sidecar、扩展 0.2.5（未推送，发布待用户）

依据[赛事规则](https://oshwhub.com/activities/ai-hardware-tool-ecosystem)、[嘉立创活动页](https://activity.jlc-bbs.com/activity-detail/26120400562)和[官方 FAQ](https://oshwhub.com/article/article_lmhssouw)核对。项目已经具备本地演示和交付材料。**当前新版仍在本地，未推送源码、未上传视频、未发布扩展、未代为提交，发布待用户确认执行**。官方赛事页面列出的提交日期为 2027 年 2 月 12 日，具体时刻以提交页面为准。

## 对照官方要求

| 项目 | 核对结果 | 证据及剩余工作 |
| --- | --- | --- |
| 赛道与大模型接入 | 有真实调用 | `agent` 模式使用模型选择工具。查看最新 `89387b4` [小米 MiMo 日志](../benchmarks/89387b4/first/xiaomi.json)中 Case-01B 的审查、计划、事务修复三次调用（4 轮、9621 tokens、`FIXED_VERIFIED`）。离线复核与确定性演示脚本本身不调用模型。 |
| 开源交付和开发历史 | 公开仓库已核实，新版未推送待同步 | GitHub 返回[仓库](https://github.com/IUaena-CC/circuitguard-eda)可见性为 public，默认分支 main。本地首个提交为 2026-12-05，有多日开发记录。当前本地候选版未推送，参赛报名和项目审核状态没有从仓库推断。 |
| 中文文档、目标和至少三个运行案例 | 已核对 | [安装与命令](../README.md)、[八套工程和预期结果](ACCEPTANCE.md)、[0.2.5 独立解包八例复验](reports/cases-d189f59.json)。可分别核验 Case-01 人工复核、01B 验证修复、04 无改动和 05A 回滚。 |
| 演示视频 | 已完成全新实录与字幕，待用户发布 | [最新实录记录](DEMO_RECORDING_025.md)、[成片分镜](DEMO_VIDEO_SCRIPT.md)与[视频简介](VIDEO_DESCRIPTION.txt)为 `ae64a5b` / `89387b4` 全新 9 份真机录像 19 段按序精剪、静音配底部单行克制中文字幕、无合成旁白/假动画、零复用旧画面，总时长 `04:27`（`266.700 s` / `5334` 帧 / `38` 条字幕）：含 `00:00` EDA `4.1.123` Case-01 `70.20s` 原生窗口实录（`0.2.5` 扩展小窗在线、`quick_audit_highlight`、2 Critical、新导出非空双 PNG + HTML/JSON/MD，前 `37.45s` 路径框深色遮罩）、`01:10` 无弹窗 HTML 报告、`01:18` Case-03 隔离副本真实 `52.52s` 五门禁修复与有界补布源码/4 项离线回归（`FIXED_VERIFIED`、Critical `3→0`、飞线 `0`、C3 `~2.17 mm`、越界 `0`、原样未变；原版无轮次字段不宣称触发重试）及 `01:52` Case-03 真实前后 PCB/原理图对比、`02:16` M4 两板原生复验（Case-02 `87/87`、Case-03 `98/98`、最大 `0.0042 mm`）及 Case-05A 45 mil 冲突回滚（`ROLLBACK_SAFE`，逐字节恢复、Pin-Net 差异 `0`）、`02:47` Codex CLI 与 `03:17` Antigravity Neon High 三工具只读 MCP 实测（均 `3/3 协议成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致`，本次只读不计为新五门禁）以及 `03:49` 终端实跑 `89387b4` 校验（原 `60/84` → 选定 `67/84` → 最终 `70/84`、10 家 7/7、两家 403）与 M1–M5 / 2026-12-20 A1 / `199/188` 回归回看。最终仅保留本次 `04:27` 实际成片；此前 `93d9f89` 的 `03:42` 实录、`03:05` 合成旁白视频及 B 站 `02:18` 视频退为历史存档。 |
| 话题 | 已核对 | [README](../README.md) 和[视频简介](VIDEO_DESCRIPTION.txt)均含 #嘉立创EDA AI生态热身赛。上传时保留全文。 |
| 正式提交 | 未推送，待用户发布与提交 | 发布同一版本的源码、视频和扩展，核对公开访问后由用户在活动页提交。报名、单人单项目与选定赛道信息由活动后台确认。 |

## 项目自设目标与风险

- **M5 真机通过**。在 `b894c1d` 上重新检查了原理图和 PCB 的可见内容、标记清除与零告警对照。见[真机记录](M5_VERIFICATION.md)。
- **A2 最新同版实测（`89387b4`）**。0.2.5 含有界原生布线重试引擎 `89387b4` 已完成 12 家 × 7 例实测并入库，严格区分原始首轮与选定首轮（详见[89387b4 逐项证据](../benchmarks/89387b4/README.md)与[证据选择记录](../benchmarks/89387b4/attempts/selection.json)）：
  - **原始首轮（12 家调度）**：`60/84`、8 家完整 `7/7`（[调度清单](../benchmarks/89387b4/attempts/scheduler-manifest.json)）；智谱原网关 7 次 HTTP 503（`0/7`，原失败日志保留于 [`attempts/raw-original/zhipu.json`](../benchmarks/89387b4/attempts/raw-original/zhipu.json)），Anthropic 3 例 HTTP 400（`4/7`），Gemini 与 Qwen 各 7 项 HTTP 403 计入分母；
  - **选定首轮**：智谱 `glm-5.4` 经已配置的腾讯云 TokenHub 完整七例 `7/7` 整套替换（同厂商同引擎无跨路由拼接，见 [`attempts/zhipu-tokenhub.json`](../benchmarks/89387b4/attempts/zhipu-tokenhub.json) 与 [`first/zhipu.json`](../benchmarks/89387b4/first/zhipu.json)），选定首轮 `67/84`（不将 `67/84` 表述为原始一次性首轮）；
  - **定向复测与最终累计**：Anthropic 针对首轮失败 3 例（`Case-03`、`Case-05A`、`Case-05B`）第 1 轮定向复测 `2/3`（[`attempts/raw-retest/anthropic-1.json`](../benchmarks/89387b4/attempts/raw-retest/anthropic-1.json)）、第 2 轮三例整体 `3/3`（[`retest/anthropic.json`](../benchmarks/89387b4/retest/anthropic.json)），累计 `7/7`；最终累计 `70/84`、**10 家完整 `7/7`**，Gemini 与 Qwen 各 7 项 HTTP 403 计入分母。至少 10 家是项目自设目标；官方兼容性按同一作品版本、同一组样例中实测通过的开发厂商计数。历史录像基线 [`93d9f89`](../benchmarks/93d9f89/README.md) 与更早 [`8a63201`](../benchmarks/8a63201/README.md) 单独保留不混计。
- **扩展交付与可复现说明**。已完成 0.2.5 安装、关闭重开、5 次独立窗口冷启动、PCB 点击联动、只读审计取消和独立副本五门禁；智谱 ERC 正常执行，缺陷板语义门禁正确失败。当前可复现 0.2.5 `.eext`（SHA-256 `7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`）采用 LF 规范化打包，与旧真机实装包（SHA-256 `8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF`）**仅文本换行格式不同**（五项归档条目规范化后逐字节一致、PNG 二进制未变），且已于独立源码解包环境重建验证 SHA-256 完全相同（见[复现证据](reports/eext-repro-evidence.json)与[实测](STABILITY_025.md)）。2026-12-25（北京时间）在 Windows 覆盖安装 `CircuitGuard-6fae197-RC.zip` 中的 `0.2.5` 扩展（SHA-256 `7815b943bc7df09ab407c0a7d7de16de0274930b27e66358830f312ec556b301`）后，于嘉立创 EDA 专业版 `4.1.123` 冷启动会话打开 `Case-01` 隔离副本（Sidecar 运行 `6fae197` 源码与本机现有 API 配置）完成小窗在线补验：DeepSeek（`deepseek-chat`）**只读审计对话** 3 轮完成 `inspect_project_hsg`、`run_electrical_audit`、`query_lcsc_specs`、`plan_auto_fixes` 四项调用并显示最终回复，识别 2 项 Critical（`PWR_FB_OVER_VOLTAGE`、`CAP_DERATING_VIOLATION`），预演 `MANUAL_REVIEW_REQUIRED`，小窗显示 `ByteIdentical=true`；嘉立创开放平台查询 5 片绿色 PCB（自动推断 2 层、约 `5.33 × 3.05 cm`）返回 PCB 预估 **¥22.00**、单板 BOM **¥11.76**、5 片批量 BOM **¥58.81**，10 个唯一料号中 `C20504437`（`J1`）库存不足或无库存；白色阻焊对照复测（白色、2 层、5 片）PCB 预估仍为 **¥22.00**、BOM 与缺料结果一致，未复现白色阻焊计价错误。金额与库存为实测当时返回值，在线对话与报价需自备凭据，仅查询未下单；查询前后 `Case-01` 4 个工程文件 SHA-256 全部一致，小窗与开放平台专项回归 `26/26` 通过（后续仅同步文档、打包清单与提交材料，不改动源码或扩展二进制；见[在线补验记录](STABILITY_025.md#6fae197-封版覆盖安装后的在线补验)）。当前尚未推送，发布待用户。
- **验证边界**。[最新严格格式验证](reports/strict-89387b4.json) 8 工程 24 个文件零错误，仍有 19 条警告。M1–M4 已完成独立量化；M1 连通关系 241/241，M2 参数 46/46 与 UNKNOWN 8/8，M3 10/10 去重复高危实例与洁净板无误报（严格根场景 9/9、8 类缺陷规则），M4 实现 14/14 VBUS 目标线段与去耦目标定位、最大误差 0.0042 mm、两板全板 ID 严格一致（Case-02 87/87、Case-03 98/98），微线段根因与阈值经 4.1.123 原生实测确认，[专项报告](M4_MICRO_TRACE.md)。A1 的 12 工具及 Codex CLI、Antigravity CLI 两原生宿主闭环保留 2026-12-20 独立复验归档。详见 [M1–M4 报告](QUANTITATIVE_VALIDATION.md) 与 [A1 报告](HOST_INTEGRATION_025.md)。项目未做实物制板、通电或量产可靠性验证。以上结果不等于赛事得分或官方审核结果。

## 本轮封版检查

- 12 份选定首轮 JSON（`benchmarks/89387b4/first/*.json`）、1 份最终复测 JSON（`benchmarks/89387b4/retest/anthropic.json`）及完整调度与原始失败/复测归档（`benchmarks/89387b4/attempts/`，含 `scheduler-manifest.json`、`selection.json`、`raw-original/zhipu.json`、`raw-retest/anthropic-1.json`、`raw-retest/anthropic-2.json`）均为 `89387b4`，七个用例的编号与顺序一致。每家保留请求型号、实际记录的型号、路由、工具调用和原始命令，不隐瞒任何失败或复测。[复现方式](../benchmarks/89387b4/README.md)
- 当前 `04:27`（`266.700 s` / `5334` 帧 / `38` 条单行底部字幕）参赛实录基于 `ae64a5b` / `89387b4` 全新 9 份真机录像 19 段精剪（静音无合成旁白/假动画、零复用旧画面，覆盖 Case-01 扩展高亮、Case-03 隔离五门禁修复与前后对比、M4+Case-05A 回滚、两宿主只读 MCP `3/3` 协议回复及 `89387b4` `60/84→67/84→70/84` 实跑校验，详见[最新实录记录](DEMO_RECORDING_025.md)与[成片分镜](DEMO_VIDEO_SCRIPT.md)）；本次只读 MCP 实测与 2026-12-20 A1 完整五门禁两宿主归档严格区分，此前 `93d9f89` 的 `03:42`、旧 `03:05` 合成旁白视频与 B 站 `02:18` 视频退为历史存档，最终仅保留实际成片。
- **最终回归**：全量 `199/199`，独立源码 ZIP 离线 `188/188`，零失败、零跳过；Case-03 在真实 EDA 连续 `3/3` 五门禁全通过，归档工具专项 `31/31`。
- 0.2.5 修复 ERC 隔离、宿主联动、启动及只读取消；后续补充 M2 电气参数语义、M4 Case-02 微线段标准化（`93d9f89`）、独立量化脚本、有界原生布线重试（`89387b4`）与 12 家模型重跑归档。0.2.5 可复现扩展采用 LF 规范化，SHA-256 `7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`，与旧实装仅换行不同、已独立重建 SHA 相同；当前未推送，公开发布待用户。

## 复核顺序

在候选 ZIP 解压目录或 Git 工作区依次运行 `npm ci`、`npm run typecheck`、`npm run preflight`、`node scripts/check-release-evidence.mjs`（默认核验最新 `89387b4`：`firstPass=67` 选定首轮、`passed=70/84`、`complete=10`；核验录像历史基线加 `--revision 93d9f89`，更早归档加 `--revision 8a63201` 或 `--revision 0780eaf`）、`npm run test:offline`，以及三例无密钥离线审计（`node bin/circuitguard.mjs audit examples/01_ldo_dcdc_overvoltage --json`、`examples/04_clean_reference_board`、`examples/05b_unknown_part_offline`）。ZIP 不含 `.git`、`.env`；预检已支持 ZIP 并在独立解压目录通过。最终独立 ZIP 解包离线 `188/188` 通过、归档工具专项 `31/31` 通过，当前 `89387b4` 严格校验 24/24 通过（[strict-89387b4.json](reports/strict-89387b4.json)）。启动专业版并配置器件库后运行 `npm test` 和 `node scripts/demo-walkthrough.mjs --auto`。

需要独立复现模型调用时，先配置已授权的模型凭据，再运行 `node bin/circuitguard.mjs agent examples/01b_feedback_only --provider deepseek --fix --copy-to tmp/agent01`。请使用新的输出目录，模型服务可能计费。

独立验收的实验设置、证据与剩余提交事项见[独立终审记录](FINAL_JUDGE_ACCEPTANCE.md)与[历史评委复验记录](JUDGE_REVIEW.md)。
