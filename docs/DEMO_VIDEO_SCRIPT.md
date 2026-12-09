# 《CircuitGuard》02:18 无旁白卡点演示脚本与发布归档（对标第 51 集官方节奏）

> **正式成片**：[Bilibili 演示视频 (`BV1NwCbz2EjN` · 02:18 · 1080p 30fps)](https://www.bilibili.com/video/BV1NwCbz2EjN/)  
> **设计思路**：直接采用嘉立创官方第 51 集《我用 AI，在嘉立创 EDA，画了块 4 层板》的高燃快节奏视觉语言——**零语音旁白、120 BPM 电子科技配乐卡点 + 样本级 UI 音效（按键 / 点击 / 告警 / 倒带 / 水晶门禁和弦）、LED 点阵矩阵灯牌、激光扫描 Before/After 对比幕布、3D 倾斜五重门禁叠层，以及对第 51 集同款 4 层板（`prompt-badge-4layer`）接力终审收口**——锁定核心提交 [`8b3455d`](https://github.com/IUaena-CC/circuitguard-eda/commit/8b3455d)。
>
> **参赛话题（视频简介必含）**：`#嘉立创EDA AI生态热身赛` ｜ `#嘉立创EDA CLI API AI硬件开发工具生态热身赛`  
> **官方评审 4 要素核对**：① 痛点场景与目标；② 真实输入 / 真机操作 / 可核验结果（正常闭环修复）；③ **条件变化或异常冲突边界处理（必演：`Case-05A` `ROLLBACK_SAFE` + `Case-05B` `PART_SPEC_UNKNOWN`）**；④ 对照目标完成情况、现有限制与一键复现方法。

---

## 一、视觉组件与分屏语言

1. **极简顶部状态栏 + 浮动 API 胶囊**：
   - **6 段进度**：`01 痛点与破局` · `02 语义审图高亮` · `03 五重门禁修图` · `04 回滚与防幻觉` · `05 4层真板 & 11模型` · `06 边界与开源复现`
   - **API 胶囊**：实时显示 `generateIndicatorMarkers` / `SCH_Source*` / `PCB_Drc` / `undoLastCommandGroup` / `buildHsgFromEpro2` 等真实底层调用。
2. **底部单行浮窗字幕胶囊**：精炼短句主标题 + 技术参数副标，无冗长段落遮挡画面。
3. **动态交互特征**：
   - LED 点阵矩阵灯牌：`>_ CircuitGuard`（Amber + Cyan 呼吸点亮）；
   - 激光扫描对比幕布与实时计数器：`4.81V → 3.3273V`、`VBUS 6.0mil → 20.6mil`、`去耦电容 26.0mm → ≤4mm`；
   - 彩色多 Agent 光标（`Audit`、`Fix-SCH`、`Fix-PCB`、`Move-PCB`、`Click Critical`）+ 点击波纹反馈。

---

## 二、02:18 逐节分镜与时间轴（与 B 站 `BV1NwCbz2EjN` 帧级对齐）

| 时间轴 | 顶部 API 胶囊 | 画面动态与真实证据展示 | 底部短句字幕 |
| --- | --- | --- | --- |
| **`00:00 – 00:08`** | `ERC = 0 / DRC = 0 ≠ 安全上电` | 痛点钩子开场：`04.0s` 警报击穿绿灯，展示 `4.81V → 3.3V` 击穿与 `6.3V @ 12V` 电容耐压倒挂 + `Case-01` 红框原理图 | **ERC=0 / DRC=0 却一上电烧板？**（传统规则看不懂芯片耐压 · 分压过压 · 大电流线宽） |
| **`00:08 – 00:16`** | `Zero Runtime Deps · 12 Tools · 15 Rules` | `>_ CircuitGuard` LED 点阵点亮，随后 4 张核心能力卡踩拍弹入（`.eprj3/.epro2` 直读、68 类手册、双画布高亮保 ID 修图、五重门禁回滚） | **CircuitGuard · AI 画板的最后一道语义安全门** |
| **`00:16 – 00:26`** | `lceda-pro bridge · 194ms 离线构建 HSG` | macOS 终端实录敲入 `circuitguard doctor` 与 `audit case01 --html`，`194ms` 检出并弹出 `2 CRITICAL LOCKED` 印章 | **一行命令，194ms 毫秒级构建硬件语义图** |
| **`00:26 – 00:40`** | `eda.sch_Drc / pcb_Canvas · generateIndicatorMarkers` | 经典左终端 + 右 `Case-01` 原理图/PCB 双画布分屏；视角平滑放大、`Audit` 光标点选并框出 `CG-001 (4.81V>3.6V)` 与 `CG-002 (6.3V<12V)` | **双画布红框定位：4.81V 过压击穿 + 耐压倒挂** |
| **`00:40 – 00:58`** | `SCH_Source* · 严格保留 Unique ID 原位替料` | `40–50s` 青色激光幕布横扫 `Case-01` Before/After（`R1=100kΩ/R2=22kΩ → 3.3273V`，`C1 → C29823 25V`）；`50–58s` 展开 **3D 倾斜 5-Gate 叠层**逐一变绿并锁定 `FIXED_VERIFIED` | **保 ID 精准调阻替料，五重门禁全绿才落盘** |
| **`00:58 – 01:14`** | `PCB_Drc 写回 20.6mil + 去耦电容缩距 ≤ 4mm` | `Case-02`（Type-C `CC 5.1kΩ` + I2C `4.7kΩ` + `VBUS 20.6mil`）与 `Case-03`（去耦电容 `26.0mm → 4.0mm`）双线激光修复与 `DRC=0 / 飞线=0` 归零 | **原理图 + PCB 跨域联动：CC 补全 · 线宽写回 · 重连** |
| **`01:14 – 01:28`** | `undoLastCommandGroup + SHA-256 快照回滚` | 音乐抽鼓进入悬念：**必测边界 `Case-05A`** 强推 `45mil` 触发 `Gate3/Gate4 BLOCKED` → 倒带音效触发 `undoLastCommandGroup` → 弹出 `ROLLBACK_SAFE` 与 `byteIdenticalToInitial: true` | **必测边界 Case-05A：冲突拦截 → ROLLBACK_SAFE** |
| **`01:28 – 01:36`** | `PART_SPEC_UNKNOWN · NO_CHANGES_NEEDED` | 左右双卡：左 `Case-05B` 断网未知芯片标 `Confidence: Low` 拒瞎猜；右 `Case-04` 健康参考板 `49.04ms` 零修改零误报放行 | **拒绝大模型幻觉改图 · 健康板零修改零误报** |
| **`01:36 – 01:54`** | `buildHsgFromEpro2 · 6 块开源真板实测` | 致敬官方 7 色切换，每 2 秒拍点切板：`prompt-badge-4layer`（295 器件零误报）→ `Candis-ESP32S31.epro2` → `ESP32` → `USB-Hub-2.0`（抓出 `CC2` 漏填）；`104–114s` 光标点击 `usbhub_audit.html` 的 `Critical (1)` 过滤 | **接力终审官方 295 器件 4 层板 · 免解压直读 .epro2** |
| **`01:54 – 02:06`** | `11 大模型 66/66 PASS · MCP / CLI 双生态` | [GitHub Pages](https://iuaena-cc.github.io/circuitguard-eda/) 实测表垂直缓动全景 + 4 张战绩卡弹出（11 家模型 / `66/66 PASS` / `8b3455d` / `Claude Code + Antigravity`） | **11 家大模型 66/66 全通过 · 已接入 Claude Code & Antigravity** |
| **`02:06 – 02:13`** | `Apache-2.0 · 39 Unit Tests · preflight 6/6` | 左卡诚实交代 3 条工程限制（不替代 SPICE/SI、CLI 默认串行、68 类手册未知降级）；右终端打字输出 `git clone / npm run preflight / npm test / npm run verify-cases` | **如实交代工程边界 · 一条命令全量本地复现** |
| **`02:13 – 02:18`** | `>_ CircuitGuard · v1.0 (8b3455d)` | 5 枚彩色 Agent 光标环绕 `>_ CircuitGuard` LED 点阵灯牌收尾：`让 AI，安全画板。` + `$ npx circuitguard audit --fix --html` | — |

---

## 三、已发布视频简介与置顶链接模板

- **视频地址**：`https://www.bilibili.com/video/BV1NwCbz2EjN/`
- **开源仓库**：`https://github.com/IUaena-CC/circuitguard-eda`
- **在线交互对比展厅**：`https://iuaena-cc.github.io/circuitguard-eda/`
- **单文件 HTML 报告示例**：`https://iuaena-cc.github.io/circuitguard-eda/reports/usbhub_audit.html`
- **参赛话题**：`#嘉立创EDA AI生态热身赛 #嘉立创EDA CLI API AI硬件开发工具生态热身赛`
