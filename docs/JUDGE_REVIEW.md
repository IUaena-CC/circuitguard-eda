# 0.2.5 封版包独立验收

2026-12-19/20 · 评委视角模拟验收 · 被检包 CircuitGuard-d189f59-RC.zip

原始候选包 SHA-256：92FB2B368550377CADAEB31C6043C0121A5B08CAAD4BE807CADCCC25F79C5FA9。独立解压至系统临时目录，开始时无 Git、node_modules 或 .env。Windows、Node.js 24.15.0，已安装嘉立创 EDA 专业版 4.1.123（HALF_OFFLINE，既有器件库）。扩展在既有 EDA 用户配置中重新导入原包，未清空用户配置。验收是项目内部模拟，赛事官方尚未审核。

> 该报告记录前一候选包的独立验收。2026-12-20 追加完成 [M1–M4 独立量化](QUANTITATIVE_VALIDATION.md)、[A1 多宿主原生复验](HOST_INTEGRATION_025.md)，并修复 M2 的电压参数语义、未知识别及条件性 FT 引脚问题。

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
| 模型归档 | 8a63201 12 家 ×7，70/84，10 家完整通过；Gemini/Qwen 403，xAI 进程异常后完整重跑。 |

[导入扩展](assets/judge025/jinstall.png) · [体检](assets/judge025/jaudit.png) · [PCB 定位](assets/judge025/jpcb.png) · [无凭据询价提示](assets/judge025/jnoquote.png) · [离线器件快查](assets/judge025/jlookup.png) · [五关通过](assets/judge025/jgates.png)

## 发现并修复

- 原版 ZIP 的预检依赖 git ls-files，失败会中断完整演示。已支持无 Git 的源码归档扫描，并新增当前证据及严格报告校验，区分 Git 版本历史和解包证据。
- 扩展手册曾提供 0.2.4 文件名。已统一为 0.2.5，明确 ZIP 路径、安装依赖、需 EDA 或凭据的功能。
- Sidecar 默认回环监听。新增非回环监听的 token 要求、opaque origin（如 null）认证要求及回环 Host 校验；无 Origin 的嘉立创宿主连接仍通过本机真机复验。
- 原版无模型配置仍显示可选模型。修复无就绪模型的提示与请求保护，最终重新安装的 0.2.5 真机在无模型配置时禁用 AI 发送，预演仍成功。[截图](assets/judge025/jnomodel.png)。
- 原片未显示异常回滚。补入本次八例结果及实际模型归档核验的终端记录，成片 03:05。
- 旧版证据、M1–M4 尚未建立独立统计的量化目标、A1 历史宿主结果均标明范围。保留逐例可复现证据。

## 官方提交边界

根据[嘉立创活动页](https://activity.jlc-bbs.com/activity-detail/26120400562)及[赛事 FAQ](https://oshwhub.com/article/article_lmhssouw)，作品需要公开源码、中文文档、验收表、可运行案例和包含真实操作与异常处理的演示视频，并保留统一话题。新版候选包已在本地准备，正式参赛仍待公开源码、视频与报名提交。活动页面时区显示不同，具体截止时刻以提交页面为准。模型兼容性证据采用 8a63201 引擎的同版七例，后续改动涉及 Sidecar 本机安全、预检、小窗提示与材料，CLI 审查及修复引擎和样例内容未变。

独立复验采用已装好的桌面 EDA 与器件库，尚未在另一台全新操作系统上验证 EDA 安装器。

最终修订后全量测试 141/141，离线 130/130（独立解包环境），均无跳过。类型检查及 ZIP 预检通过。最终安装的扩展包 SHA-256 为 8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF。[重新导入](assets/judge025/jinstall-final.png)。
