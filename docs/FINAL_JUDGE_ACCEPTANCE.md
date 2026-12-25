# 0.2.5 评委视角独立终审记录

日期：2026-12-25（同步 `6fae197` / `CircuitGuard-6fae197-RC.zip` 覆盖安装后小窗在线补验；延续 2026-12-23 `89387b4` 引擎实证与严格校验）。评审初始基线为本地候选包 `CircuitGuard-d6218f0-RC.zip`（对应 `93d9f89` 录像与初始复验时点），随后完成 `89387b4` 有界原生布线加固并入库最新引擎实证基线 `89387b4`，并在 `6fae197` 封版覆盖安装后补充小窗在线核验（后续提交仅同步文档、打包清单与提交材料，不改动源码或扩展包）。当前变更仅在本地工作区，**尚未推送远程仓库，公开发布与赛事提交待用户确认执行**。参考 [嘉立创活动要求](https://activity.jlc-bbs.com/activity-detail/26120400562)。

## 复现与原始证据

- 从外层候选 ZIP 解包，30 项清单 SHA-256 全部一致。再解包内层源码 ZIP，在独立目录依次执行 `npm ci`、`npm run typecheck`、`npm run preflight`、`npm test`、`npm run test:offline`。`d6218f0-RC` 初始候选阶段全量 191/191、离线 180/180，均无跳过。
- 最新严格格式校验：8 套工程 24 个文件通过（0 错误、19 警告，见 [`docs/reports/strict-89387b4.json`](reports/strict-89387b4.json)；独立解包换行可能产生信息项）。
- 三个无模型密钥的离线审计独立复现：Case-01 检出 `PWR_FB_OVER_VOLTAGE`、`CAP_DERATING_VIOLATION`；Case-04 零问题；Case-05B 保留 `PART_SPEC_UNKNOWN`。
- 最新 A2 模型证据（引擎基线 `89387b4`）已真实入库并通过 `node scripts/check-release-evidence.mjs` 离线核验（详见 [`benchmarks/89387b4/README.md`](../benchmarks/89387b4/README.md) 与 [`attempts/selection.json`](../benchmarks/89387b4/attempts/selection.json)）：
  - **原始首轮（12 家一次调度）**：`60/84`、8 家完整 `7/7`（[`scheduler-manifest.json`](../benchmarks/89387b4/attempts/scheduler-manifest.json)）；其中智谱原网关 7 次 HTTP 503（`0/7`，原日志保留于 [`attempts/raw-original/zhipu.json`](../benchmarks/89387b4/attempts/raw-original/zhipu.json)）、Anthropic 3 例 HTTP 400（`4/7`）、Gemini 与 Qwen 各 7 项 HTTP 403 计入分母；
  - **选定首轮**：智谱 `glm-5.4` 经已配置的腾讯云 TokenHub 完整七例重跑 `7/7` 整套替换（同厂商同引擎无跨路由拼接，保留原失败日志与 TokenHub 调度 [`attempts/zhipu-tokenhub.json`](../benchmarks/89387b4/attempts/zhipu-tokenhub.json)），选定首轮为 `67/84`（区分于原始首轮 `60/84`，不将 `67/84` 称为原始一次性首轮）；
  - **定向复测与最终累计**：Anthropic 针对首轮失败的 3 例（`Case-03`、`Case-05A`、`Case-05B`）定向复测第 1 轮 `2/3`（[`attempts/raw-retest/anthropic-1.json`](../benchmarks/89387b4/attempts/raw-retest/anthropic-1.json)）、第 2 轮三例整体 `3/3`（[`retest/anthropic.json`](../benchmarks/89387b4/retest/anthropic.json)），累计 `7/7`；最终累计 `70/84`、**10 家完整 `7/7`**，Gemini 与 Qwen 各 7 项 HTTP 403 计入分母。
- 历史录像基线 `93d9f89`（70/84、10 家 7/7）另以 `--revision 93d9f89` 独立核验、不与 `89387b4` 混计。完整 A1 五门禁双宿主实证见 2026-12-20 [归档](HOST_INTEGRATION_025.md)，本次视频为双宿主只读调用和修复预演。

## 视频与材料修订

- 基于提交 `ae64a5b` 与 `89387b4` 引擎实证全新真机实录并精剪为 `04:27`（实测 `266.700 s`，`5334` 帧，`1920×1080 / 20 fps`，无音轨，`38` 条单行底部中文字幕，9 份全新源、19 个片段、18 个切点，零复用历史 `93d9f89` 旧视频画面）。7 处中段静态等待共 `196.0 s` 均在对应字幕精确披露秒数，另移除 `01-eda-live.mp4` 末尾 `9.10 s` 重复 PCB 尾帧。
- **重点新增与隐私处理**：新增 Case-03 隔离副本真实 `52.52 s` 五门禁修复（`FIXED_VERIFIED`、Critical `3→0`、飞线 `0`、C3 约 `2.17 mm`、越界 `0`、原样例未变，并直读 `src/fixer/auto-fixer.ts:L1046–L1140` 与实跑 `4/4` 离线回归证明有界单次重布，如实说明原版日志无内部轮次字段、不宣称本轮触发重试）、Case-03 真实前后 PCB/原理图对比，以及终端实跑 `89387b4` 三阶段模型证据核验（`60/84 → 67/84 → 70/84`、10 家全过、两家 403、智谱 TokenHub 与 Anthropic 恢复）与 `199/188` 回归核对。Case-01 前 `37.45 s` 小窗路径框已做 `#081020` 深色局部遮罩，小窗关闭后即取消遮罩；全片解码、61 点黑屏抽样与 SRT/manifest 路径防泄露扫描全部通过。
- 双宿主（Codex CLI、Antigravity CLI / Gemini Neon High）本轮均为 Case-01B 隔离副本纯只读三工具 MCP 实测（均 `3/3` 底层协议成功，原样与副本哈希一致），与 2026-12-20 A1 完整写入及五门禁归档严格区分。此前 `93d9f89` 的 `03:42` 实录、05:55 初版、`03:05` 合成旁白视频及 B 站 `02:18` 视频退为历史归档。参见[视频实录](DEMO_RECORDING_025.md)、[精确媒体清单](reports/demo-025-media.json)、[实录协议核验](reports/demo-025-live.json)。
- README、验收表、视频分镜、发布简介、预览页统一当前 `04:27` 成片时间轴、只读实证边界与 `89387b4` 最新证据口径；独立解包读者可在源码目录查看相对文档链接。公开仓库未推送，历史视频与新版候选包状态均已标注。

## 扩展可复现打包

当前可复现 `.eext` 包（SHA-256 `7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`）与视频中的旧真机实装包（SHA-256 `8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF`）**仅文本换行格式不同**（构建脚本已统一文本条目 LF，PNG 二进制保持原字节，五项归档条目规范化后逐字节完全一致）。已在独立源码解包环境与本地构建中分别独立重建，**两者 SHA-256 完全相同**（`7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`），新增两项构建测试通过。

视频中的实际安装使用旧包 `8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF`；当前交付归档使用可复现包。见[扩展复现证据](reports/eext-repro-evidence.json)。

## 封版覆盖安装后小窗在线补验（2026-12-25）

2026-12-25（北京时间）在 Windows 上，从 `CircuitGuard-6fae197-RC.zip` 覆盖安装 `0.2.5` `.eext`（SHA-256 `7815b943bc7df09ab407c0a7d7de16de0274930b27e66358830f312ec556b301`）后，在嘉立创 EDA 专业版 `4.1.123` 冷启动会话中打开 `Case-01` 隔离副本（Sidecar 运行 `6fae197` 源码与本机现有 API 配置）。该补验独立于 `ae64a5b` 的 `04:27` 演示成片（成片未录制本段在线对话或实时报价），详见[在线补验记录](STABILITY_025.md#6fae197-封版覆盖安装后的在线补验)。

- **小窗 AI 在线对话**：选择 **只读审计对话** 与 **DeepSeek (direct)**，实际启动 `deepseek-chat`；3 轮完成 `inspect_project_hsg`、`run_electrical_audit`、`query_lcsc_specs`、`plan_auto_fixes` 四项工具调用并显示最终回复；检出 2 项 Critical（`PWR_FB_OVER_VOLTAGE`、`CAP_DERATING_VIOLATION`），预演为 `MANUAL_REVIEW_REQUIRED`，小窗显示 `ByteIdentical=true`。
- **嘉立创开放平台实时询价与 SMT 库存**：小窗查询 5 片绿色 PCB（自动推断 2 层、约 `5.33 × 3.05 cm`），返回 PCB 预估 **¥22.00**、单板 BOM **¥11.76**、5 片批量 BOM **¥58.81**；10 个唯一立创料号中 `C20504437`（`J1`）显示库存不足或无库存。
- **白色阻焊对照复测**：仅将阻焊颜色改为白色重新查询，报价详情显示白色、2 层、5 片，PCB 预估仍为 **¥22.00**，BOM 金额与缺料结果一致；本次未复现白色阻焊计价错误。
- **完整性、专项回归与口径边界**：独立核对查询前后 `Case-01` 4 个工程文件的 SHA-256，全部一致；小窗与嘉立创开放平台专项回归 `26/26` 通过。金额与库存为实测当时的返回值，在线对话与实时报价需自备 `.env` 凭据，本次仅执行只读审计与查询，未下单。

## 阶段性回归与发布状态

首次增加构建测试后全量为 192/193；Case-03 的原生自动布线留一根未布通飞线，PCB DRC 与飞线验证失败，事务逐字节恢复。隔离复测一次失败、一次成功（五门禁全部通过、DRC 零违规、飞线 0），Antigravity 复核原生路由在完成状态仍可能残留飞线，新实现（`89387b4`）先核对飞线、短暂等待再次确认，仅在仍有飞线时对本次授权的路由网络有限重布一次。保留五门禁、锁定线、保护网、命令组事务及超时取消确认。新增 4 项 mock 回归通过。

已核验的**回归结果**：
- 最终全量 `199/199`、独立源码 ZIP 离线 `188/188`。零失败、零跳过，类型检查、无 Git 预检、模型证据校验及扩展独立重建均通过。
- 引擎修复后、归档工具新增测试前：Case-03 在真实 EDA 中连续 `3/3` 五门禁全通过（0 失败、0 跳过）；全量回归 `197/197`（零失败、零跳过）；独立源码 ZIP 离线测试 `186/186`（同前；此前仅新增扩展构建测试时为 `182/182`）。
- 归档工具专项测试：`31/31` 通过。
- 严格格式校验：[`docs/reports/strict-89387b4.json`](reports/strict-89387b4.json) 8 工程 24 文件 0 错误 19 警告。
- `89387b4` 引擎 A2 12 家模型实证已完整入库并离线验证通过（`firstPass=67` 选定首轮 / 原始 `60/84`、`passed=70/84`、10 家完整）。
- **未推送与发布状态**：所有最新提交与材料尚在本地，**未推送至公开远程仓库，发布新版源码、扩展与视频及赛事提交均待用户确认执行**。
