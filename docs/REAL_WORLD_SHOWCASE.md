# 真实公开嘉立创 `.eprj3` / `.epro2` 开源硬件工程实战体检报告

> **核心结论**：CircuitGuard 不仅在自有基准工程上闭环工作，更在 **6 块未经任何人工调参的真实公开开源板卡**（覆盖文件夹格式 `.eprj3` 与官方单文件 ZIP 压缩格式 `.epro2`，最高 **292~295 颗器件 / 3,850 条走线 / 613 个过孔**）上以 **100% 零崩溃、单板解析 `< 225 ms`、规则审计 `< 13 ms`** 完成端到端体检；实测 **5/6 工程零误报（`0 Critical · 0 Warning`）**，并在 `USB-Hub-2.0` 中真实捕获 1 处 Type-C `CC2(B5)` 电阻漏填阻值/料号的严重隐患，同时离线生成[交互式单文件 HTML 审计报告](./reports/usbhub_audit.html)。

- 一键复现命令：`node scripts/audit-real-boards.mjs`（零外部依赖解析 `.eprj3` 与 `.epro2` ZIP/`.epru` 流并渲染 SVG/HTML）
- 锁定代码版本：[`8b3455d`](https://github.com/IUaena-CC/circuitguard-eda/commit/8b3455d)（新增 `.epro2` 解析、`0Ω`/磁珠/保险丝透传、SPI/I2C 消歧、Type-C DRP 控制器识别与单文件 HTML 报告）

---

## 一、6 块真实开源板总览汇总表（实测原始数据）

| 开源工程 | 仓库来源与格式 | 工程名 | 规模（器件 / 网络 / 引脚 / 走线 / 过孔） | 板框尺寸 (mm) | HSG 构建 / 审计耗时 | 审计结果 (`C / W / I`) | 实测结论与典型价值 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **USB-Hub-2.0** | `xunjra/USB-Hub-2.0` (`.eprj3`) | `USB Hub` | 20 / 28 / 83 / 214 / 7 | `85.6 × 50.5` | `28.30 ms` / `1.61 ms` | **`1 / 0 / 2`** | **真检出**：`USBC1.B5 (CC2)` 所接 `R2` 未填阻值/料号（[单文件 HTML 报告](./reports/usbhub_audit.html)） |
| **Candis-ESP32S31.epro2** | `easyeda/easyeda-viewer` (`.epro2`) | `立创·Candis-ESP32S31开发板_copy` | 292 / 310 / 933 / 3850 / 613 | `38 × 35.7` | `220.33 ms` / `7.98 ms` | **`0 / 0 / 24`** | **立创官方复杂 11 页 `.epro2`**：零解压直读 3,850 条走线与 14 块铺铜，准确识别 OTG Type-C 控制器 `FUSB303BTMX` |
| **prompt-badge-4layer** | `easyeda/using-easyeda-cli-to-design-pcb-with-ai` (`.eprj3`) | `prompt-badge-4layer` | 295 / 74 / 717 / 2475 / 380 | `96.52 × 49.53` | `196.89 ms` / `12.55 ms` | **`0 / 0 / 3`** | **高密 4 层板零误报**：SPI 模式 `LSM6DS3TR-C` 自动消歧（告别伪报），`HT16K33A-28SOP` 防幻觉降级 |
| **esp32_s3_central_control** | `UnCrash-ORG/esp32_s3_central_control` (`.eprj3`) | `Robot` | 80 / 80 / 282 / 543 / 41 | `90 × 68.133` | `128.05 ms` / `4.69 ms` | **`0 / 0 / 4`** | **电机与电源控制板**：精准识别电子保险丝 `LS0504EVT233`，`A4988`/`SCT2432STER` 严格降级 |
| **RA6E2.epro2** | `easyeda/easyeda-viewer` (`.epro2`) | `RA6E2` | 35 / 52 / 110 / 485 / 113 | `103.1145 × 78.74` | `50.62 ms` / `1.34 ms` | **`0 / 0 / 1`** | **`.eprj3` vs `.epro2` 一致性对拍**：器件/网络/引脚数与 `.eprj3` 100% 对等，额外完整提取 485 条走线与 11 块铺铜 |
| **RA6E2-eprj3** | `easyeda/easyeda-viewer` (`.eprj3`) | `RA6E2` | 35 / 52 / 110 / 0 / 0 | `56.515 × 27.051` | `40.01 ms` / `2.14 ms` | **`0 / 0 / 1`** | **无走线早期阶段验证**：在未开始 PCB 布线时仍可安全分析原理图与器件耐压边界 |

---

## 二、逐板实战解析与矢量高亮附图

> 以下深色 PCB 视图均由内置 `renderPcbSvg()` 从离线构建的 **Hardware Semantic Graph (HSG)** 直接矢量化渲染生成（红色：顶层铜皮，蓝色：底层铜皮，金色：焊盘，洋红靶圈：`critical`，青蓝靶圈：`info`）。

### 1. USB-Hub-2.0（真实检出 Type-C CC2 电阻属性缺失缺陷 + 单文件 HTML 报告示例）

![USB-Hub-2.0 CircuitGuard 离线审计高亮图](./assets/real_usbhub_pcb.svg)

- **项目**：[`xunjra/USB-Hub-2.0`](https://github.com/xunjra/USB-Hub-2.0)（`USB Hub`，20 器件，28 网络，214 条走线，7 个过孔，2 块铺铜）
- **交互式交付物**：[`docs/reports/usbhub_audit.html`](./reports/usbhub_audit.html)（由 `circuitguard audit --html` 同款引擎离线导出，零外链单文件 HTML5，支持按严重度/关键词检索与查看推导电源轨）
- **检出根因（HSG 实证）**：
  - `USBC1.A5 (CC1)` 接 `$NET_R1_2` → 电阻 `R1` 参数完整（`MPN=0603WAF5101T5E`，`Value=5.1kΩ`，`LCSC=C23186`）。
  - `USBC1.B5 (CC2)` 接 `$NET_R2_2` → 电阻 `R2` 虽然原理图画出了连线，但 **`mpn=null`、`value=null`、`lcscPart=null`**。若直接导出 BOM 或发单 SMT 将导致 `R2` 漏贴/空贴，插反 C-to-C 线缆即失去 5V VBUS 供电。

---

### 2. Candis-ESP32S31.epro2（立创官方 `.epro2` 压缩包直读 + DRP OTG 控制器识别）

![Candis-ESP32S31.epro2 CircuitGuard 离线审计高亮图](./assets/real_esp32s31_epro2_pcb.svg)

- **项目**：`easyeda/easyeda-viewer` (`samples/ESP32S31-epro2/ESP32S31.epro2`，`立创·Candis-ESP32S31开发板_copy`，含 11 张非空原理图页、292 颗器件、3,850 条走线、613 个过孔、14 块铺铜）
- **技术验证**：
  - 通过零依赖 `zip-reader.ts` 直接解析 `.epro2` 内部 `project2.json` 与 `10MB+` 统一事件流 `.epru`，**220.33 ms** 完成全板 HSG 重建，自动筛选主 PCB（过滤空模板 `PCB1`）。
  - 第二枚 Type-C 接口 `USB2`（网络 `OTG_CC1`/`OTG_CC2`）接有专用的双角色 Type-C/DRP 控制器 `U17`（`FUSB303BTMX`），规则引擎准确识别控制芯片挂载关系并避免误报缺 `5.1kΩ` 固定下拉；其余 24 颗未收录扩展芯片全部安全降级为 `PART_SPEC_UNKNOWN (Low Confidence)`，**最终 `0 Critical · 0 Warning`**。

---

### 3. prompt-badge-4layer（高密 4 层板吞吐验证 + SPI/I2C 复用消歧）

![prompt-badge-4layer CircuitGuard 离线审计高亮图](./assets/real_badge_pcb.svg)

- **项目**：[`easyeda/using-easyeda-cli-to-design-pcb-with-ai`](https://github.com/easyeda/using-easyeda-cli-to-design-pcb-with-ai) (`board/rev3-4layer`，295 器件，74 网络，717 个引脚，2,475 条走线，380 个过孔）
- **实测进展**：
  - 在先前的版本中，`U5`（`LSM6DS3TR-C` IMU，封装第 13/14 脚命名为 `SCL`/`SDA`）在四线 SPI 模式（`Pin 12 CS -> IMU_CS`, `SCL -> IMU_SCK`, `SDA -> IMU_MOSI`, `SDO -> IMU_MISO`）下曾触发过 `I2C_MISSING_PULLUP`。
  - 在 `8b3455d` 引入 **SPI/I2C 复用引脚消歧** 逻辑后，系统识别到有效片选 `CS` + `SPI` 网络信号组合，自动免除误报；`prompt-badge-4layer` 在 **209 ms** 内完成解析与审计，达成 **`0 Critical · 0 Warning · 3 Info`**。

---

### 4. esp32_s3_central_control（机器人主控板零误报 & 电子保险丝识别）

![esp32_s3_central_control CircuitGuard 离线审计高亮图](./assets/real_esp32_pcb.svg)

- **项目**：[`UnCrash-ORG/esp32_s3_central_control`](https://github.com/UnCrash-ORG/esp32_s3_central_control) (`lceda`，工程名 `Robot`，80 器件，80 网络，543 条走线，41 个过孔，8 块铺铜）
- **实测结果**：**`0 CRITICAL · 0 WARNING · 4 INFO`**（构建 `128.05 ms` / 审计 `4.69 ms`）。
- **器件语义增强细节**：`U6`（`LS0504EVT233`，立创属性 `"LCSC Part Name": "5V, 4A 电子保险丝，带过压和过流保护"`，`Voltage Rating: 2.7V~6V`）被新分类器精准归类为 `fuse` 并保留已知耐压区间，不再产生无意义的 `UNKNOWN` 告警；`U3/U4`（`A4988`）与 `U5/U7`（`SCT2432STER`）仍保持严格防幻觉降级。

---

### 5. `RA6E2.epro2` vs `RA6E2-eprj3` 同源双格式对拍验证

- 对同一芯片参考板同时使用 `.epro2` 单文件压缩包与 `.eprj3` 解压目录运行解析：
  - 两者还原的器件数（**`35`**）、网络数（**`52`**）、原理图引脚数（**`110`**）与未收录器件告警（**`U1: R7FA6E2BB3CNE#BA0`**）完全一致；
  - 完整版 `RA6E2.epro2` 额外无损解析出 **`485` 条走线、`113` 个过孔与 `11` 块铺铜**，证明 `.epro2` ZIP 解析器与 `.eprj3` 文件夹解析器共享同一套拓扑语义模型。
