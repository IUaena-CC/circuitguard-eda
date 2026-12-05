export { computeProjectDigest, createProjectSnapshot, restoreProjectSnapshot } from './snapshot.ts';
export type { ProjectDigest, ProjectSnapshot } from './snapshot.ts';
export { runFiveGateVerification } from './verifier.ts';
export { autoFixProject } from './auto-fixer.ts';
export type {
  AppliedFixRecord,
  AutoFixOptions,
  AutoFixResult,
  AutoFixStatus,
  FiveGateReport,
} from './types.ts';
