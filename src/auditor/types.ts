import type { HardwareSemanticGraph } from '../parser/types.ts';
import type { EnrichOptions, EnrichedComponent } from '../specs/enricher.ts';
import type { PcbCraftsmanshipReport } from './pcb-craft.ts';

export type AuditRuleCode =
  | 'PWR_FB_OVER_VOLTAGE'
  | 'PWR_FB_UNDER_VOLTAGE'
  | 'PWR_VIN_EXCEED_MAX'
  | 'PWR_VIN_UNDER_MIN'
  | 'PWR_EN_FLOATING'
  | 'PWR_CHARGER_PROG_INVALID'
  | 'IO_LEVEL_EXCEED_MAX'
  | 'TYPEC_MISSING_CC_PD'
  | 'I2C_MISSING_PULLUP'
  | 'MCU_RESET_MISSING_PULLUP'
  | 'CAP_DERATING_VIOLATION'
  | 'MOS_BODY_DIODE_REVERSE'
  | 'LED_CIRCUIT_INVALID'
  | 'PCB_DECOUPLING_TOO_FAR'
  | 'PCB_TRACE_CURRENT_UNDERSIZE'
  | 'PCB_CRAFT_GEOMETRY'
  | 'PCB_CRAFT_DFM'
  | 'PART_SPEC_UNKNOWN';

export type AuditSeverity = 'critical' | 'warning' | 'info';

export type AuditCategory =
  | 'power_tree'
  | 'voltage_domain'
  | 'interface_bus'
  | 'derating_polarity'
  | 'pcb_layout'
  | 'component_spec';

export interface AuditFinding {
  id: string;
  code: AuditRuleCode;
  severity: AuditSeverity;
  category: AuditCategory;
  title: string;
  message: string;
  mathEvidence?: string;
  components: string[];
  nets: string[];
  schematicMarkers: Array<{ x: number; y: number; label: string }>;
  pcbMarkers: Array<{ xMil: number; yMil: number; layerId?: number; primitiveId?: string; label: string }>;
  autoFixable: boolean;
  remediation: {
    summary: string;
    suggestedAction?: Record<string, unknown>;
  };
}

export interface InferredRail {
  net: string;
  voltageV: number | null;
  isGround: boolean;
  isSupplyRail: boolean;
  estimatedCurrentA: number | null;
  sourceDescription: string;
  regulatorFeedback?: {
    regulatorDesignator: string;
    rTopDesignator: string;
    rBotDesignator: string;
    rTopOhms: number;
    rBotOhms: number;
    vrefV: number;
    voutSetpointV: number;
  };
}

export interface AuditOptions {
  netVoltagesV?: Record<string, number>;
  netCurrentsA?: Record<string, number>;
  minPowerTrackWidthMil?: number;
  maxDecouplingDistanceMm?: number;
  includePcbCraftFindings?: boolean;
  enrichOptions?: EnrichOptions;
}

export interface AuditResult {
  projectName: string;
  projectDir: string;
  auditDurationMs: number;
  hsg: HardwareSemanticGraph;
  enrichedComponents: EnrichedComponent[];
  rails: Record<string, InferredRail>;
  pcbCraftsmanship?: PcbCraftsmanshipReport;
  findings: AuditFinding[];
  counts: {
    critical: number;
    warning: number;
    info: number;
  };
}
