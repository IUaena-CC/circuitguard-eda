# CircuitGuard 0.2.5 最新参赛实录记录（`ae64a5b` / `89387b4` 全新真机实录）

> **录制与实证基线**：提交 `ae64a5b`（引擎与多模型实证基线 `89387b4`，嘉立创 EDA 专业版 `4.1.123`，扩展版本 `0.2.5`）；全部 9 份原始录屏均为全新真机实录，**零复用此前 `93d9f89` 旧视频画面**
> **成片形式**：真实多窗口连续 1.0× 原速录屏精剪 · 静音 + 单行克制中文字幕 · 无合成旁白 · 无假动画
> **最终成片总时长**：`04:27`（实测 `266.700 s` · `1920×1080` · `20 fps` · H.264 `yuv420p` · `5334` 帧 · `38` 条中文字幕）
> **多宿主本轮只读实测状态**：Codex CLI 与 Antigravity CLI（Gemini Neon High）均 `3/3 工具底层协议成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致`（纯只读边界，不计为新五门禁闭环）

本文档如实记录 `0.2.5`（`ae64a5b`）最新参赛成片的全部 9 份真实原始录屏、19 段成片时间轴、7 处静态等待剪辑（共 `196.0 s`，全部在对应字幕明确标秒）、隐私路径遮罩与媒体核验结果。此前 `93d9f89` 的 `03:42` 实录、`03:05` 中文合成旁白视频及 B 站 `02:18` 演示视频（`BV1NwCbz2EjN`）均保留为历史归档，不再作为当前成片对外表述。

---

## 一、成片总览与时间轴（`04:27` · 9 份全新源 · 19 段 · 18 切点）

完整帧级清单、9 份新原始录屏 SHA-256、全部 38 条字幕及黑屏抽样见[媒体清单元数据](reports/demo-025-media.json)与[本轮实录核验 JSON](reports/demo-025-live.json)：

| 场次 | 成片区间 | 保留时长 | 对应全新原始录屏 | 实录核心内容 |
| --- | --- | ---: | --- | --- |
| 场次 1 | `00:00` – `01:10` | `70.20s` | `01-eda-live.mp4`（原 `79.30s`） | 嘉立创 EDA `4.1.123` Case-01 `0.2.5` 小窗 `quick_audit_highlight`、2 项 Critical、双画布 5+5 标记与新导出 PNG/报告（前 `37.45s` 对小窗路径框做 `#081020` 局部遮罩；移除末尾 `9.10s` 重复 PCB 尾帧） |
| 场次 1B | `01:10` – `01:18` | `8.00s` | `01b-report-live-clean.mp4`（原 `12.00s`） | 现场打开本次新生成的无弹窗单文件离线 HTML 审查报告（Grade C、2 Critical 与矢量 PCB 定位） |
| 场次 2 | `01:18` – `01:52` | `33.50s` | `02-case03-live.mp4`（原 `79.60s`） | **重点**：`89387b4` 有界单次补布源码（`src/fixer/auto-fixer.ts:L1046–L1140`）+ `4/4` 离线回归 + Case-03 隔离副本真实 `52.52s` 五门禁全过（`FIXED_VERIFIED`、Critical `3→0`、飞线 `0`、C3 约 `2.17 mm`、越界 `0`、原样例未变；省略 `36s` 与 `8s` 静态等待） |
| 场次 2B | `01:52` – `02:16` | `24.00s` | `02b-case03-before-clean.mp4` / `after-clean.mp4`（各 `15.60s`） | Case-03 真实前后对比（各无升级弹窗）：PCB 修复前 `C3` 超距 `>25 mm` → 修复后移近至 `~2.17 mm` 且补 `R3/R4` 重布；原理图修复前 `5V→3.3V` 直连与 `Q1` 反接 → 修复后插入 `10kΩ/20kΩ` 分压并调换 `Q1` 源漏 |
| 场次 3 | `02:16` – `02:47` | `31.00s` | `03-native-validation.mp4`（原 `91.60s`） | M4 两板原生 PCB API 物理测量（Case-02 `87/87` 误差 `0.0014 mm`、Case-03 `98/98` 误差 `0.0042 mm`）与 Case-05A 强推 `45 mil` 冲突安全回滚（`ROLLBACK_SAFE`，1 条 DRC 违例 + 2 条飞线，逐字节恢复且 Pin-Net 差异 `0`；省略 `24s` 与 `32s` 等待） |
| 场次 4A | `02:47` – `03:17` | `30.00s` | `05-codex-live.mp4`（原 `72.10s`） | Codex CLI 原生 stdio MCP 只读三工具实测（Case-01B 隔离副本：`3/3` 底层协议成功，11 器件 / 6 网络 / 1 Critical / 0 Warning / 预演 1 项，原样与副本哈希一致；省略 `38s` 等待） |
| 场次 4B | `03:17` – `03:49` | `32.00s` | `06-agy-live.mp4`（原 `94.10s`） | Antigravity CLI（Gemini Neon High）原生 stdio MCP 只读三工具实测（`3/3` 底层协议成功，原样与副本哈希一致，字幕明确声明纯只读边界；省略 `31s` 与 `27s` 等待） |
| 场次 5 | `03:49` – `04:27` | `38.00s` | `04-evidence-live.mp4`（原 `40.05s`） | 终端连续实跑 `show-evidence.ps1`（`89387b4`）：原 `60/84` → 智谱 TokenHub 整套替换后选定 `67/84` → Anthropic 两轮定向复测（`2/3→3/3`）后最终 `70/84`、10 家全过、Gemini/Qwen 两家 403 保留分母；严格校验 `24/24`、M1–M5 量化、2026-12-20 A1 归档及 `ae64a5b` 最终回归 `199/199`（离线 ZIP `188/188`） |

---

## 二、重点核验细节与诚实边界声明

### 1. Case-01 原生小窗与路径遮罩（`00:00` – `01:18`）
- **实装与可复现扩展说明**：真机环境实装历史 `0.2.5` 包（SHA-256 `8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF`）；当前可复现 LF 规范化包为 `7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`，两者仅文本换行格式不同，已独立重建验证 SHA 相同（[`reports/eext-repro-evidence.json`](reports/eext-repro-evidence.json)）。
- **隐私遮罩**：`01-eda-live.mp4` 在 `00:00.000`–`00:37.450` 小窗开启期间，项目路径下拉框（`x=725..1180, y=146..181`）含本机路径，已以与输入框背景一致的 `#081020` 深色块精准覆盖文字；`00:37.450` 小窗关闭后即刻切分取消遮罩，不遮挡后续画布任何内容。
- **本轮全新导出产物**：检出 `Critical = 2`（`PWR_FB_OVER_VOLTAGE`、`CAP_DERATING_VIOLATION`），原样例与副本哈希一致（`copySameAsSource=true`）；新导出非空双画布 PNG（[原理图实录 PNG](assets/demo025/schematic_annotated.png)，`133,266 B` · [PCB 实录 PNG](assets/demo025/pcb_annotated.png)，`157,986 B`）及完整 HTML（`423,611 B`）/ JSON / Markdown 报告。

### 2. Case-03 隔离副本五门禁修复与有界补布口径（`01:18` – `02:16`）
- **真实执行日志**：在隔离副本执行 `autoFixProject`，耗时 `52.52 s` 返回 `FIXED_VERIFIED`：
  - `Critical 3 → 0`：插入 `10kΩ/20kΩ` 分压（`R3`/`R4`，`SENSOR_5V_OUT → SENSOR_5V_OUT_3V3`）、对调 `Q1` 源漏网络（`VCC_5V / VIN_RAW_5V`）、将 `C3` 移至 `(1920, -860) mil`（距 `U3.4` 约 `2.17 mm`）；
  - 五重门禁全部通过：`formatValidate` 0 错、`schErc` 0 错（1 警告）、`pcbDrc`（`repourOk=true`）0 违例、`ratlines` `0` 条、`netlistAndSemantic` `crossDomainDiff=0`、`remainingCritical=0`、`unexpectedGeometry=0`、`unexpectedChanges=0`；
  - 原始样例 `examples/03_level_mismatch_decoupling` 修复前后 SHA-256 完全一致（`d9010ec427e9...`）。
- **有界单次补布如实口径**：未改动 `ae64a5b` 引擎源码，`AutoFixResult` 不单独输出内部布线轮次（1 轮或 2 轮），因此**本片不宣称本次 Case-03 实机触发了二次重试**；有界单次补布、300 ms 飞线稳定复核、共享预算与超时取消确认逻辑由画面直读源码 [`src/fixer/auto-fixer.ts:L1046–L1140`](../src/fixer/auto-fixer.ts#L1046-L1140) 及现场实跑的 `4/4` 离线状态机回归测试（`tests/write-safety.test.mjs`，`2.52 s`）完整证明。

### 3. 双宿主只读实测与 2026-12-20 A1 完整五门禁边界（`02:47` – `03:49`）
- 本轮 Codex CLI 与 Antigravity CLI（`gemini-4-neon-high`）均在隔离 Case-01B 副本上执行**纯只读三工具 stdio MCP**（`inspect_project_hsg`、`run_electrical_audit`、`plan_auto_fixes`），两宿主均取得 `3/3` 底层协议成功回复（11 器件、6 网络、1 Critical、0 Warning、预演 `WILL_APPLY_AND_VERIFY` / `dryRun=true`），原工程与输入副本 SHA-256 均未变化。
- **严格边界声明**：本轮双宿主实录为纯只读实测，**不计为新的五重门禁写入闭环**；完整的两宿主原生 MCP 隔离试修与独立五重门禁复验归档为 **2026-12-20 A1 独立复验**（见 [`HOST_INTEGRATION_025.md`](HOST_INTEGRATION_025.md)，12/12 stdio 工具、Antigravity CLI + Codex CLI 闭环）。

### 4. `89387b4` 模型证据与 M1–M5 实证（`03:49` – `04:27`）
- 终端实时执行 `show-evidence.ps1`（内部调用 `node scripts/check-release-evidence.mjs --root <REPO>/benchmarks/89387b4 --revision 89387b4`），直读 [`benchmarks/89387b4/attempts/selection.json`](../benchmarks/89387b4/attempts/selection.json) 与 [`scheduler-manifest.json`](../benchmarks/89387b4/attempts/scheduler-manifest.json)：
  - 原始 12 家一次调度：`60/84`（8 家完整 `7/7`；智谱原网关 7 次 HTTP 503；Anthropic 3 例 HTTP 400；Gemini/Qwen 各 7 项 HTTP 403 计入分母）；
  - 智谱 `glm-5.4` 经已配置腾讯云 TokenHub 整套 7 例重跑 `7/7` 替换（保留原失败日志，无跨路由拼接）→ **选定首轮 `67/84`**；
  - Anthropic 针对首轮失败 3 例（`Case-03`、`Case-05A`、`Case-05B`）定向复测第 1 轮 `2/3`、第 2 轮三例整体 `3/3`（累计 `7/7`）→ **最终累计 `70/84`、10 家完整 `7/7`**，两家 HTTP 403 保留计入分母；
  - 同步展示 `strict-89387b4.json`（8 工程 24 源文件 0 错误 19 警告）、M1 `241/241`、M2 `46/46` 与 `8/8` UNKNOWN、M3 去重 `10/10`（洁净板 0 误报）、M4 `87/87` & `98/98`（最大误差 `0.0042 mm`）、M5 `b894c1d` 基线双画布 5+5 标记、2026-12-20 A1 归档与 `ae64a5b` 最终回归 `199/199`（独立 ZIP 离线 `188/188`）。

---

## 三、成片媒体核验与历史归档区分

- **成片媒体核验（已通过）**：
  - 成片文件：`CircuitGuard-0.2.5.mp4`（`12,729,344 B`，SHA-256 `9b29211b431738eb309e257514a9bd0227661382e4ae1e2ffea538c993b7f262`），`1920×1080`、`20.0 fps`、H.264 `yuv420p`、CRF 18、`hasAudio=false`、`5334` 帧（`00:04:26.700` = `04:27`），`decodeVerified=true`；
  - 字幕文件：`CircuitGuard-0.2.5.srt`（UTF-8，`4,963 B`，SHA-256 `70f2ca6b33d854b79045781958242c1398aae562c19afc42fd2fab2c2d20c7cd`，`38` 条）；
  - 质量与防泄露核验：`blackScreenCheck.passed=true`（`blackdetect` 0 区间，61 个亮度抽样 0 黑屏）、`legacyFootageReused=false`（全部 9 份源均非历史 `93d9f89` 文件）、`privacyLeakFindings=[]`（SRT 与 manifest 0 路径/用户名泄露）。
- **历史视频区分**：此前 `93d9f89` 的 `03:42` 精剪版、`05:55` 初版、`03:05` 中文合成旁白视频、B 站 `02:18` 历史视频（`BV1NwCbz2EjN`）及 `v0.2.3 .eext` 发布包均归档保留为历史版本，不作为当前交付成片。

[本轮实录核验 JSON](reports/demo-025-live.json) · [成片媒体清单 JSON](reports/demo-025-media.json) · [原理图实录 PNG](assets/demo025/schematic_annotated.png) · [PCB 实录 PNG](assets/demo025/pcb_annotated.png)

---

## 四、关联文档

- [成片分镜与复现步骤](DEMO_VIDEO_SCRIPT.md)
- [视频发布简介](VIDEO_DESCRIPTION.txt)
- [A1 2026-12-20 完整两宿主五门禁归档](HOST_INTEGRATION_025.md)
- [M1–M4 独立量化报告](QUANTITATIVE_VALIDATION.md) · [M4 微线段专项](M4_MICRO_TRACE.md)
- [89387b4 最新 12 家 × 7 例多模型实测](../benchmarks/89387b4/README.md) · [93d9f89 历史 12 家 × 7 例实测](../benchmarks/93d9f89/README.md)
- [独立终审记录](FINAL_JUDGE_ACCEPTANCE.md) · [AI Agent 赛道终审记录](FINAL_REVIEW.md) · [量化目标验收表](ACCEPTANCE.md)
