# CircuitGuard 0.2.5 独立量化复验（M1–M4）

本轮于 2026-12-20 在 Windows、Node.js 24、嘉立创 EDA 专业版 CLI 4.1.123（HALF_OFFLINE）上完成。Antigravity（Gemini Helium Extra High）编写测量程序、独立真值清单与回归用例，Codex 复核来源、代码及原生数据，合入后执行验收。全部测量保留固定分母和原始结果。以下为仓库八套实例的样本统计。2026-12-22 在 `93d9f89` 上利用已归档原生网表复比 M1（241/241）、重跑 M2/M3 与 M4 两板真机复验。

## M1 原理图连接关系

| 统计 | EDA 原生 Protel2 | CircuitGuard HSG | 差异 |
| --- | ---: | ---: | ---: |
| 工程 | 8 | 8 | 0 |
| 器件 | 87 | 87 | 0 |
| 网络 | 55 | 55 | 0 |
| 已连接引脚－网络对 | 241 | 241 | 0 |

逐对比较得到 TP=241、FP=0、FN=0，Precision、Recall、F1 均为 100%。172 个 HSG NC 引脚在 Protel2 网表的连接块中均无连接。原生格式不枚举 NC，故主要分母是 241 条已连接关系。所有工程源文件哈希一致，自建无头会话全部关闭。八套样例均为单页，跨页边界另有合成测试。

原生真值来自 `SCH_Netlist.getNetlist('Protel2')`，本机文档标注该接口已被 `SCH_ManufactureData.getNetlistFile` 替代。复核保留精确网络名称、重复引脚、缺失与多出记录。原生导出的 `PROTEL NETLIST 2.0` 键值结构经真实样本修正解析器。Codex 另将八份原生网表与当前 HSG 重新比较，241/241 一致。

- 运行 `node scripts/measure-m1.mjs --archive-dir tmp/m1-protel2 --out tmp/m1.json`
- [统计 JSON](../benchmarks/quantitative/m1-result.json) · [脱敏原生网表](../benchmarks/quantitative/m1-protel2/)

## M2 电气参数与 UNKNOWN

| 检查项 | 初次发现 | 修复后 |
| --- | ---: | ---: |
| 已知料号参数/字段检查 | 39/46（84.78%） | 46/46（100%） |
| UNKNOWN 注入 | 7/8（87.50%） | 8/8（100%） |
| 数据手册文本提取和阴性对照 | 5/5 | 5/5 |

独立清单覆盖 19 个料号、17 个厂商，46 项包含 40 个核心数据手册检查与 6 个字段语义及解析检查。部分参数在不同 API 表面复核，计数为检查项。所有条目逐一链接公开原厂资料、原厂镜像、指定料号的供应商规格或 USB-IF 标准。15 项原厂 PDF、10 项原厂产品页、5 项原厂镜像数据手册、6 项经销商托管的原厂 PDF、6 项经销商产品页、3 项经销商 PDF、1 项标准文档，详见真值清单。参数原值、单位、容差与来源类别可直接查阅。

本轮修复型号匹配边界，拒绝 `CH3400-CUSTOM-IC` 的假阳性；区分器件额定值、IC 工作范围及绝对最大值；LED 正向压降不再误当额定耐压；连接器额定电压正确读取；AO3401A 通过立创料号和封装名称双证据解析 MPN。STM32G030 按 DS12991 标注数字 FT 与受模拟模式、上下拉和供电条件约束的 FT 引脚；PA0 的条件性耐压不会自动放宽 Case-03 的审查。AMS1117、TP4056 的绝对最大值与工作值分字段输出，未知工作上限明确空值。原 46 项检查分母保持，3 项 IC 额定电压检查改用对应语义字段。

五次提取 API 测试使用四份来源可追溯的改写数据手册文本和一份无参数阴性对照。未在本项中用 EDA 在线库查询或任意原始 PDF 的端到端 OCR/抽取准确率替代这些检查。样本通过率不能外推到任意器件库或所有 PDF 布局。

- 运行 `node scripts/measure-m2.mjs --strict-exit --out tmp/m2.json`
- [参数真值与出处](../benchmarks/quantitative/m2-truth.json) · [统计 JSON](../benchmarks/quantitative/m2-result.json)

## M3 高危缺陷召回与洁净板

独立真值来自样例原始工程记录、预设故障、配置与物理公式；以规则码、严重程度、必要器件和网络逐一匹配，拒绝重复计数。

| 口径 | TP | FN | FP | Recall |
| --- | ---: | ---: | ---: | ---: |
| 8 次工程审查（原始实例） | 12 | 0 | 0 | 100% |
| 去除 2 条完全重复反馈过压实例 | 10 | 0 | 0 | 100% |
| 进一步合并同根场景 | 9 | 0 | 0 | 100% |

10 个独立料号/物理缺陷实例中含原理图 7 个、PCB 3 个；唯一洁净基准 Case-04 无 Critical、Warning、Info 误报。Case-05B UNKNOWN 正确命中 1/1。当前实例覆盖 8 类缺陷规则，严格根场景为 9 类，未覆盖所有 17 条缺陷及工艺规则。Case-03 的 PA0 处于条件性 FT，未获工作模式证明时保留保守告警。

- 运行 `node scripts/measure-m3.mjs --strict --out tmp/m3.json`
- [预设真值](../benchmarks/quantitative/m3-truth.json) · [统计 JSON](../benchmarks/quantitative/m3-result.json)

## M4 原生 PCB 物理测量

嘉立创 EDA 原生 `PCB_PrimitiveLine.getAll`、`PCB_PrimitiveComponent.getAllPinsByPrimitiveId` 等读取走线及焊盘中心坐标。实际读取的坐标单位为 mil，1 mil = 0.0254 mm。分别在 Case-02、Case-03 隔离工程中运行，独立计算物理量，并按同一 primitiveId、层与线段端点逐个匹配 HSG 和审查结果。

| 核心检查 | 原生 API 独立真值 | CircuitGuard 报告 | 误差 |
| --- | --- | --- | ---: |
| Case-02 VBUS 最窄铜线 | 14 条均为 6 mil（0.1524 mm） | 14/14 违规线段 ID 匹配，6 mil | 0 mm |
| Case-02 IPC-2221 安全线宽估算（1.5 A、1 oz、10°C） | 20.6879 mil | 20.69 mil，向上取 21 mil | 约 0.0001 mm |
| Case-03 U3.4 到 C3.1 去耦距离 | 28.244190 mm | 28.24 mm | 约 0.0042 mm |

两板各抽取 12 条额外走线、10 个焊盘，另有 6 对物理距离与 Case-03 的 4 个过孔；Case-02/03 最大坐标或数值误差分别为约 0.0014 / 0.0042 mm，小于项目 0.1 mm 门槛。目标 VBUS 14 个违规 ID 全部匹配，画布标记的显示上限为 10，Case-03 两个目标焊盘均定位至正确器件。Codex 另在独立 EDA 副本原生读取了两板所有线与焊盘，核对上述最小线宽与距离。

**全板 ID 严格一致性复验通过**。此前 Case-02 磁盘 88 条线、原生 API 87 条，该差异来自 I2C_SDA 的 `9fc03f4a8f7c0b06`（0.01 mil = 0.000254 mm）。在 JLCEDA Pro 4.1.123 临时副本进行原生创建阈值实测，欧氏长度不大于 0.1 mil 的测试线段均未进入原生图元列表，0.1001 mil 及以上的测试线段保存重开后保留。原段完整位于同网络焊盘及相邻线的覆盖区域，去除后 87 条活动线段、原生 PCB Protel2 网表 SHA-256、DRC、飞线及既定缺陷均一致。源码修订 `93d9f89` 中仅移除该条样例冗余记录。两板真机严格 ID 对照 Case-02 87/87、Case-03 98/98，误差分别 0.0014 / 0.0042 mm，原生会话无残留。详细实测与适用边界见 [M4 专项报告](M4_MICRO_TRACE.md) 和 [原始证据](../benchmarks/quantitative/m4-micro-trace/)。IPC-2221 为工程估算，实际制板、热测试与 IPC-2152 独立模型未在本项执行。

- 运行 `node scripts/measure-m4.mjs --dump-dir tmp/m4-dumps --out tmp/m4.json`
- [统计 JSON](../benchmarks/quantitative/m4-result.json) · [原生数据](../benchmarks/quantitative/m4-dumps/)

## 结论与适用范围

M1、M2 的数值验收门槛在此次限定样本中达到；M3 的召回率和洁净板零误报目标达到，独立根场景与规则覆盖数量已逐项说明；M4 目标定位及数值误差达到，两板全板 ID 严格一致性通过。实际嘉立创 EDA 画布/API、工程原生文件、独立公开规格和预设真值分别作为参照。`93d9f89` 复验严格格式校验 24/24（0 错误、19 警告，见 [strict-93d9f89.json](reports/strict-93d9f89.json)），最新 `89387b4` 严格格式校验同样为 8 工程 24 文件 0 错误、19 警告（见 [当前报告](reports/strict-89387b4.json)）。该统计为项目内可复验实验，赛事官方评分和实物上电可靠性尚待相应验证。
