import type { AuditOptions, AuditResult, AuditRuleCode } from '../auditor/types.ts';
import type { LcedaRunner } from '../bridge/lceda-runner.ts';

export type AutoFixStatus = 'MANUAL_REVIEW_REQUIRED' | 'NO_CHANGES_NEEDED' | 'FIXED_VERIFIED' | 'ROLLBACK_SAFE';

export interface AppliedFixRecord {
  findingId: string;
  code: AuditRuleCode;
  action: string;
  summary: string;
  details?: Record<string, unknown>;
}

export interface FiveGateReport {
  formatValidate: {
    passed: boolean;
    details: Array<{ file: string; ok: boolean; errors: number }>;
  };
  schErc: {
    passed: boolean;
    errorCount: number;
    warningCount: number;
    errors: unknown[];
  };
  pcbDrc: {
    passed: boolean;
    violations: unknown[];
    repourOk?: boolean;
    repourError?: string | null;
  };
  ratlines: {
    passed: boolean;
    unroutedCount: number;
  };
  netlistAndSemantic: {
    passed: boolean;
    crossDomainDiffCount: number;
    uncoveredPins: string[];
    netNameConflicts: number;
    missingInPcb: string[];
    extraInPcb: string[];
    padNetMismatches: number;
    remainingCriticalCount: number;
    capacitorMismatches?: string[];
    routeNets?: string[];
    unexpectedGeometry?: string[];
    unexpectedChanges?: string[];
  };
  allPassed: boolean;
}

export interface FixProgressEvent {
  stage:
    | 'flushing_gui'
    | 'snapshot_created'
    | 'mutating_eda'
    | 'running_five_gates'
    | 'completed'
    | 'rolled_back';
  message: string;
  timestamp: string;
  details?: Record<string, unknown>;
}

export interface AutoFixOptions {
  runner?: LcedaRunner;
  auditOptions?: AuditOptions;
  timeoutMs?: number;
  reuseSessionId?: string;
  autoReuseGuiSession?: boolean;
  onProgress?: (event: FixProgressEvent) => void;
}

export interface AutoFixResult {
  status: AutoFixStatus;
  projectDir: string;
  durationMs: number;
  digestBefore: string;
  digestAfter: string;
  byteIdenticalToInitial: boolean;
  pinNetDiffFromInitialCount: number;
  appliedFixes: AppliedFixRecord[];
  gates: FiveGateReport | null;
  rollbackReason?: string;
  manualReviewReasons?: string[];
  sessionReused?: boolean;
  reusedSessionId?: string | null;
  preAudit: AuditResult;
  postAudit: AuditResult;
}
