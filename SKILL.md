---
name: circuitguard
description: >-
  Cross-datasheet semantic verification, dual-canvas marker highlighting, and transactional
  auto-fix agent for JLCEDA Pro / EasyEDA Pro (`.eprj3`) projects. Use whenever an engineering
  project needs deeper electrical review beyond ERC/DRC: power divider feedback over/under-voltage,
  capacitor voltage derating (<1.25x / <1.5x), 5V-to-3.3V IO level mismatches, P-MOS reverse-polarity
  orientation, missing Type-C CC 5.1kΩ pull-downs or I2C pull-ups, decoupling capacitor PCB distance,
  IPC-2221 high-current trace width sizing, visual canvas annotation, or 5-gate verified auto-repair
  with byte-exact SHA-256 rollback.
---

# CircuitGuard Agent Skill

CircuitGuard complements EasyEDA / JLCEDA Pro's native ERC/DRC with deterministic cross-datasheet reasoning, `.esch2`/`.epcb2` hardware semantic graph (HSG) inspection, canvas indicator highlighting, and atomic `SCH_Source*` / `PCB_Drc` auto-repair protected by 5 verification gates and byte-exact rollback.

## When to Use CircuitGuard

- Before tape-out / SMT ordering of any JLCEDA Pro or EasyEDA Pro `.eprj3` project.
- After AI-assisted or manual schematic/PCB changes when you want automated safety checks for overvoltage burnouts, missing Type-C `5.1kΩ` CC resistors, missing I2C pull-ups, thin power tracks, or far decoupling capacitors.
- Do **not** replace basic `easyeda-cli` documentation lookups (`doc api`, `doc format`) with CircuitGuard; use `circuitguard` specifically for semantic audit, enrichment, visual annotation, verification gates, and guarded repair.

## Standard CLI Workflow

Run via `circuitguard` (or `node bin/circuitguard.mjs` inside the repository):

```bash
# 1. Check local JLCEDA Pro / EasyEDA Pro CLI bridge & sessions
circuitguard doctor

# 2. Offline parse .eprj3 -> Hardware Semantic Graph JSON
circuitguard inspect <projectDir> --out hsg.json

# 3. Enrich specs (built-in IC DB + local circuitguard.specs.json + optional online LCSC & datasheet text)
circuitguard enrich <projectDir|hsg.json> [--online] [--datasheet part.txt]

# 4. Run 5-category semantic & PCB physical audit + live canvas markers & PNG/Markdown report
circuitguard audit <projectDir> --highlight --export-report ./audit-out

# 5. Preview auto-fixes safely (dry-run by default), then execute transactional repair
circuitguard fix <projectDir>            # read-only dry-run plan
circuitguard fix <projectDir> --apply    # snapshots, patches, 5-gate verifies, or rolls back

# Unified single-command workflow:
circuitguard run <projectDir> --audit --json
circuitguard run <projectDir> --fix --copy-to ./fixed-copy --json

# Multi-vendor LLM Tool-Calling Agent loop (supports 16 vendors + OpenRouter/SiliconFlow):
circuitguard providers
circuitguard agent <projectDir> --provider deepseek --fix --copy-to ./agent-out --json
```

## MCP Server Configuration (`circuitguard-mcp`)

Register `circuitguard-mcp` as a stdio MCP server in **Claude Code**, **Google Antigravity**, **Trae**, **Codex**, **Cursor**, or **JLCEDA Pro's dedicated Agent**:

```json
{
  "mcpServers": {
    "circuitguard": {
      "command": "node",
      "args": ["/absolute/path/to/circuitguard-eda/bin/circuitguard-mcp.mjs"]
    }
  }
}
```

### Exposed 12 Deterministic MCP Tools

| # | Tool Name | Purpose |
| --- | --- | --- |
| 1 | `check_eda_environment` | Probe `lceda-pro` / `easyeda-pro`, `doctor`, `mode`, and active sessions |
| 2 | `inspect_project_hsg` | Offline parse `.eprj3` into HSG netlist + PCB geometry + discrepancies |
| 3 | `query_lcsc_specs` | Extract component specs, `circuitguard.specs.json`, and optional `LIB_Device` lookup |
| 4 | `extract_datasheet_constraints` | Deterministically parse datasheet text limits without hallucination |
| 5 | `run_electrical_audit` | Execute all 5 deterministic semantic & physical layout rule solvers |
| 6 | `highlight_eda_markers` | Highlight findings on live schematic (`0.01inch`) and PCB (`mil`) canvases |
| 7 | `clear_eda_markers` | Clear canvas indicator markers on open sessions |
| 8 | `export_visual_audit_report` | Export `audit_report.md`, `audit_report.json`, and annotated PNG screenshots |
| 9 | `plan_auto_fixes` | Read-only dry-run plan separating auto-fixable vs manual items |
| 10 | `apply_atomic_autofix` | Execute SHA-256 snapshot + schematic/PCB fixes + 5-gate verify or rollback |
| 11 | `verify_five_gates` | Run `formatValidate`, `SCH_Drc`, `PCB_Drc`, `getRatlines`, and HSG netlist equivalence |
| 12 | `diff_project_netlists` | Verify SHA-256 hash equality and pin-to-net topology diffs |

## Hard Engineering Guardrails (Mandatory)

1. **Zero Parameter Hallucination (`UNKNOWN`)**: Whenever an IC is flagged `specStatus: "UNKNOWN"` (`confidence: "low"`), never invent `VDD_max`, `Vref`, or `V_IO_max`. Either ingest verified datasheet text via `extract_datasheet_constraints` or leave the finding for human confirmation.
2. **Respect User Windows**: Never invoke `lceda-pro stop` or kill `origin: "user"` windows. Temporary CLI sessions must always close cleanly.
3. **Byte-Exact Rollback (`ROLLBACK_SAFE`)**: If `apply_atomic_autofix` returns `status: "ROLLBACK_SAFE"`, verify `byteIdenticalToInitial === true` and `pinNetDiffFromInitialCount === 0`, then present `rollbackReason` and physical layout constraints to the user rather than forcing broken traces.
