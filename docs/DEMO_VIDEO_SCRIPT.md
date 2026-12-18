# 《CircuitGuard》新版参赛演示脚本与录屏分镜（源码基线 `0780eaf`）

> **当前基线**：源码提交 **`0780eaf`** ｜ 严格格式验证 `npm run verify:strict`：**8 工程 / 24 个原生源文件，`0` 错误、`19` 警告**
> **可执行脚本**：[`scripts/demo-walkthrough.mjs`](../scripts/demo-walkthrough.mjs)（`--dry-run` 离线预检；默认交互 / `--auto` 真机录屏）
> **多模型评测证据**：**12 厂商 × 7 用例**，10 家累计全过，首轮与复测分列展示，如实记录 Google Gemini 与 Alibaba Qwen 的 HTTP `403` 阻断；最终统计实时读取 [`benchmarks/0780eaf/README.md`](../benchmarks/0780eaf/README.md) 与 `node scripts/check-release-evidence.mjs` 输出 JSON（`revision`、`expected`、`firstPass`、`passed`、`total`、`complete`、`results`）。
>
> **旧版历史视频存档**：[Bilibili 旧版演示视频 (`BV1NwCbz2EjN` · 02:18 · 1080p 30fps)](https://www.bilibili.com/video/BV1NwCbz2EjN/)
> ⚠️ **历史说明**：该视频录制于早期版本 **`8b3455d`**（旧版 6 用例体系与原始 `Case-01` 自动换料画面），仅作开发演进留档，不代表当前 `0780eaf` 安全修订版的修复边界与评测数据。
>
> **参赛话题（视频简介必含）**：`#嘉立创EDA AI生态热身赛` ｜ `#嘉立创EDA CLI API AI硬件开发工具生态热身赛`
> **评审 4 要素核对**：① 痛点场景与目标；② 真实输入 / 真机操作 / 可核验结果；③ 异常与边界处理（`Case-01` 保留 `100µF` 人工复核、`Case-01B` 独立调反馈五关、`Case-05A` 真实 DRC/飞线 + 字节回滚、`Case-05B` `UNKNOWN`）；④ 目标完成情况、已知限制与一键复现方法。

---

## 一、新版（`0780eaf`）核心变化与脱敏规范

| 检查项 | 旧版历史（`8b3455d` / `BV1NwCbz2EjN`） | 新版演示（`0780eaf`） |
| --- | --- | --- |
| **格式严格校验** | 仅展示 `--lenient true` | `npm run verify:strict` 覆盖 **8 工程 24 个源文件**，结果 **`0` 错误、`19` 警告** |
| **`Case-01`** | 自动替换为低容值电容 | **保留 `100µF`（6.3V / 1206）并人工复核**（`MANUAL_REVIEW_REQUIRED`，退出码 `2`，2 条 Critical 保留，零写入） |
| **`Case-01B`** | 与换料同案演示 | 独立工程单独调反馈电阻至 `3.30V ±2%`，保留 `C1 (4.7µF)` 与全部布线（`routeNets=[]`），**五关全过** |
| **`Case-05A`** | 展示回滚结果与字节一致 | 强制 `45mil` 引发**真实 PCB DRC 违例或未连飞线**后回滚 `ROLLBACK_SAFE`，校验 SHA-256 逐字节一致 |
| **`Case-05B`** | 展示 `PART_SPEC_UNKNOWN` | 断言 `Critical = 0`、保留 `PART_SPEC_UNKNOWN (Low Confidence)` 且文件零修改 |
| **多模型矩阵** | 旧版 6 用例历史记录 | **12 厂商 × 7 用例**，首轮与复测分列，如实标注 Gemini 与 Qwen `403`，由 `check-release-evidence.mjs` 实时输出 |

**录屏隐私与脱敏要求**：
- 终端与屏幕画面不暴露任何本机绝对路径（用户目录、软件安装目录、临时目录），`scripts/demo-walkthrough.mjs` 自动脱敏为 `<repoRoot>`、`<tmpDir>`、`<homeDir>`、`<absPath>`；
- 不读取、不打印 `.env` 或任何 API 密钥 / Token；
- 主演示流程不调用在线模型，多模型结果直接通过 `node scripts/check-release-evidence.mjs` 与 `benchmarks/0780eaf/README.md` 展示已归档实测证据。

---

## 二、可执行演示命令

```bash
# 1. 语法检查与离线预检（不启动 EDA / 不调用在线模型）
node --check scripts/demo-walkthrough.mjs
node scripts/demo-walkthrough.mjs --dry-run

# 2. 8 工程 24 源文件严格校验（0 错误 19 警告）
npm run verify:strict

# 3. 实时核验 0780eaf 多模型证据（输出 revision/expected/firstPass/passed/total/complete/results）
node scripts/check-release-evidence.mjs

# 4. 启动新版真机演示（交互按 Enter 推进；加 --auto 自动连播）
node scripts/demo-walkthrough.mjs
```

---

## 三、新版录屏分镜与时间轴（建议 `02:30` · 1080p）

| 时间轴 | 幕次 | 命令 / API 胶囊 | 画面内容与必须定格的断言证据 | 字幕要点 |
| --- | --- | --- | --- | --- |
| **`00:00 – 00:12`** | **Scene 0：开场与严格基线** | `0780eaf · npm run verify:strict` | 切入 `ERC=0 / DRC=0 ≠ 安全上电` 痛点；运行 `npm run verify:strict`，定格 **`8` 工程、`24` 个源文件、`0` 错误、`19` 警告**。 | **ERC=0/DRC=0 仍会烧板 · 源码 `0780eaf` 严格校验 0 错误 19 警告** |
| **`00:12 – 00:28`** | **Scene 1：环境自检 + 零误报** | `circuitguard doctor · Case-04` | 展示脱敏后的 `doctor` 状态；对 `04_clean_reference_board`（25 器件）审查试修，断言 `Critical=0 / Warning=0`、`NO_CHANGES_NEEDED`、`byteIdenticalToInitial=true`。 | **先证零误报：健康参考板零修改放行** |
| **`00:28 – 00:52`** | **Scene 2A：`Case-01` 人工复核** | `generateIndicatorMarkers · MANUAL_REVIEW_REQUIRED` | 左终端 + 右画布红框标出 `4.81V` 过压与 `C1 (100µF/6.3V/1206 @ 12V)`；无安全同容同封装替代料，拒绝降容硬换，断言返回 **`MANUAL_REVIEW_REQUIRED`**（退出码 `2`）、`appliedFixes=[]`、原始 `100µF` 与磁盘 SHA-256 不变。 | **安全优先：`Case-01` 保留 `100µF` 并转人工复核** |
| **`00:52 – 01:14`** | **Scene 2B：`Case-01B` 调反馈五关** | `SCH_Source* · Case-01B · FIXED_VERIFIED` | 切入 `01b_feedback_only`（初始 `C1=4.7µF / C29823`）：仅调反馈分压使 `VDD_MCU` 落入 `3.30V ±2%`，全程保留 `C1` 与全部走线过孔（`routeNets=[]`），五关全绿返回 **`FIXED_VERIFIED`**（`Critical 1 → 0`）。 | **独立验证：`Case-01B` 单独调反馈过五关，零越界改线** |
| **`01:14 – 01:30`** | **Scene 2C：8 工程闭环速览** | `npm run verify-cases` | 快速展示 `Case-02`（Type-C CC + I2C + `VBUS 20.6mil`）、`Case-03`（`5V→3.3V` + PMOS + 去耦缩距 `≤4mm`）五关通过，以及 `Case-01C` 符号不兼容 `REPLACE_REJECTED` 安全回滚。 | **8 工程全覆盖：跨域自动修复 + 编辑器拒换回滚** |
| **`01:30 – 01:50`** | **Scene 3：`Case-05A` 真违例回滚** | `Case-05A · --min-pwr-width 45 · ROLLBACK_SAFE` | 强制 `45mil` 线宽引发拥挤通道冲突，定格门禁明细：**`gates.allPassed=false`** 且 **`pcbDrc.violations.length > 0 || ratlines.unroutedCount > 0`**（真实 DRC/飞线违例），触发回滚返回 **`ROLLBACK_SAFE`**、`byteIdenticalToInitial=true`、`pinNetDiff=0`。 | **真 DRC/飞线拦截 → SHA-256 逐字节回滚** |
| **`01:50 – 02:02`** | **Scene 4：`Case-05B` 离线防幻觉** | `Case-05B · PART_SPEC_UNKNOWN` | 对含未知芯片 `CUSTOM_ASIC_X1` 的 `05b_unknown_part_offline` 执行离线审查，断言 `Critical=0`、保留 `PART_SPEC_UNKNOWN (Low Confidence)`、文件零修改。 | **未知器件标 `UNKNOWN`，零幻觉零擅自改图** |
| **`02:02 – 02:20`** | **Scene 5：`12 厂商 × 7 用例` 实时证据** | `check-release-evidence.mjs · benchmarks/0780eaf/README.md` | 终端运行 `node scripts/check-release-evidence.mjs`，展示总览（`firstPass`/`passed`/`total`/`complete`）及各厂商 `首轮/7`、`复测累计/7 (+recovered)` 与 **Gemini / Qwen `403 blocked`**；右侧对照 `benchmarks/0780eaf/README.md`。指出小米 MiMo 实际通过腾讯云 TokenHub 接入，日志中的 `direct` 表示使用自定义端点默认路由。 | **12 厂商 × 7 用例：首轮 47/84，累计 70/84。2 家首轮全过，另 8 家复测补齐。Gemini/Qwen 403** |
| **`02:20 – 02:30`** | **Scene 6：工程边界与开源复现** | `npm run preflight · Apache-2.0` | 说明工程边界（单板唯一映射、不替代 SPICE/SI、未知芯片降级转人工），运行 `npm run preflight` 并展示开源仓库与复现命令。 | **边界透明 · 门禁可证 · 一键本地复现** |

---

## 四、发布简介模板与旧版历史声明

- **新版演示视频地址**：`（录屏发布后填入）`
- **源码版本基线**：`0780eaf`（`npm run verify:strict`：8 工程 24 源文件 `0` 错误 `19` 警告）
- **多模型 `12 厂商 × 7 用例` 实测汇总**：[`benchmarks/0780eaf/README.md`](../benchmarks/0780eaf/README.md)（首轮/复测分列，如实记录 Gemini 与 Qwen `403`；本地可执行 `node scripts/check-release-evidence.mjs` 复核）
- **开源仓库**：`https://github.com/IUaena-CC/circuitguard-eda`
- **在线交互展厅**：`https://iuaena-cc.github.io/circuitguard-eda/`
- **参赛话题**：`#嘉立创EDA AI生态热身赛 #嘉立创EDA CLI API AI硬件开发工具生态热身赛`
- **旧版历史视频存档**：`https://www.bilibili.com/video/BV1NwCbz2EjN/`（`02:18`，对应历史版本 `8b3455d` 旧版 6 用例体系与原始 `Case-01` 自动换料过程，仅作演进记录，不代表当前 `0780eaf` 行为与评测结果）
