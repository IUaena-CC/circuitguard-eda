# 0.2.5 评委视角独立终审记录

日期：2026-12-23。评审初始基线为本地候选包 `CircuitGuard-d6218f0-RC.zip`（对应 `93d9f89` 录像与初始复验时点），随后完成 `89387b4` 有界原生布线加固并入库最新引擎实证基线 `89387b4`。当前变更仅在本地工作区，**尚未推送远程仓库，公开发布与赛事提交待用户确认执行**。参考 [嘉立创活动要求](https://activity.jlc-bbs.com/activity-detail/26120400562)。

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

- 05:55 初版精剪为 03:42，保留六个真实录屏场次的十二段原速画面；六处静态等待共 123 秒通过字幕说明后省略，另移除 9.25 秒重复 PCB 尾帧。视频无音轨，32 条字幕，1080p/20fps，共 4447 帧。全片解码和 44 个黑屏抽样通过。
- **视频历史时点与最新证据区分**：当前 `03:42` 视频为 `93d9f89` 真实原始录像精剪，画面和字幕保持 `93d9f89` 录制时点真实（片段 6 实录终端核验 `93d9f89`）；后续 `89387b4` 有界布线加固后的最新 A2 模型证据与严格校验另行归档记录，未篡改原录像画面与字幕。
- 终端文字适度放大，M4 本机路径前缀遮挡；说明每个真实结果展示时点。Codex 原始终端曾将文字提及的 `apply_atomic_autofix` 计入 trace，实际结构化完成事件只有三个只读 MCP 工具；未写入工程，哈希相同。参见[视频实录](DEMO_RECORDING_025.md)、[精确媒体清单](reports/demo-025-media.json)、[实录协议核验](reports/demo-025-live.json)。
- README、验收表、视频分镜、发布简介、预览页统一当前成片时间轴、只读实证范围与 `89387b4` 最新证据口径；独立解包读者可在源码目录查看相对文档链接。公开仓库未推送，历史视频与新版候选包状态均已标注。

## 扩展可复现打包

当前可复现 `.eext` 包（SHA-256 `7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`）与视频中的旧真机实装包（SHA-256 `8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF`）**仅文本换行格式不同**（构建脚本已统一文本条目 LF，PNG 二进制保持原字节，五项归档条目规范化后逐字节完全一致）。已在独立源码解包环境与本地构建中分别独立重建，**两者 SHA-256 完全相同**（`7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`），新增两项构建测试通过。

视频中的实际安装使用旧包 `8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF`；当前交付归档使用可复现包。见[扩展复现证据](reports/eext-repro-evidence.json)。

## 阶段性回归与发布状态

首次增加构建测试后全量为 192/193；Case-03 的原生自动布线留一根未布通飞线，PCB DRC 与飞线验证失败，事务逐字节恢复。隔离复测一次失败、一次成功（五门禁全部通过、DRC 零违规、飞线 0），Antigravity 复核原生路由在完成状态仍可能残留飞线，新实现（`89387b4`）先核对飞线、短暂等待再次确认，仅在仍有飞线时对本次授权的路由网络有限重布一次。保留五门禁、锁定线、保护网、命令组事务及超时取消确认。新增 4 项 mock 回归通过。

已核验的**回归结果**：
- 最终全量 `199/199`、独立源码 ZIP 离线 `188/188`。零失败、零跳过，类型检查、无 Git 预检、模型证据校验及扩展独立重建均通过。
- 引擎修复后、归档工具新增测试前：Case-03 在真实 EDA 中连续 `3/3` 五门禁全通过（0 失败、0 跳过）；全量回归 `197/197`（零失败、零跳过）；独立源码 ZIP 离线测试 `186/186`（同前；此前仅新增扩展构建测试时为 `182/182`）。
- 归档工具专项测试：`31/31` 通过。
- 严格格式校验：[`docs/reports/strict-89387b4.json`](reports/strict-89387b4.json) 8 工程 24 文件 0 错误 19 警告。
- `89387b4` 引擎 A2 12 家模型实证已完整入库并离线验证通过（`firstPass=67` 选定首轮 / 原始 `60/84`、`passed=70/84`、10 家完整）。
- **未推送与发布状态**：所有最新提交与材料尚在本地，**未推送至公开远程仓库，发布新版源码、扩展与视频及赛事提交均待用户确认执行**。
