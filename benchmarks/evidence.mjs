const GIT_COMMIT_RE = /^[0-9a-f]{7,40}$/i;

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Pure validator checking whether a benchmark log record is a verified run
 * that completely and exclusively passes all expected benchmark case IDs.
 *
 * @param {unknown} rec
 * @param {readonly string[]} expectedIds
 * @returns {boolean}
 */
export function isVerifiedRun(rec, expectedIds) {
  if (!Array.isArray(expectedIds) || expectedIds.length === 0) {
    return false;
  }

  const expectedSet = new Set();
  for (let i = 0; i < expectedIds.length; i++) {
    const id = expectedIds[i];
    if (!isNonEmptyString(id) || expectedSet.has(id)) {
      return false;
    }
    expectedSet.add(id);
  }

  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
    return false;
  }

  if (rec.allPassed !== true) {
    return false;
  }

  if (!isNonEmptyString(rec.vendorName) || !isNonEmptyString(rec.providerId)) {
    return false;
  }

  if (!isNonEmptyString(rec.reportedModelVersion) && !isNonEmptyString(rec.configuredModel)) {
    return false;
  }

  if (typeof rec.gitCommit !== 'string' || !GIT_COMMIT_RE.test(rec.gitCommit)) {
    return false;
  }

  if (!Array.isArray(rec.cases) || rec.cases.length !== expectedSet.size) {
    return false;
  }

  const seenCaseIds = new Set();
  for (let i = 0; i < rec.cases.length; i++) {
    const entry = rec.cases[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return false;
    }
    if (entry.passed !== true) {
      return false;
    }
    const { caseId } = entry;
    if (!isNonEmptyString(caseId) || !expectedSet.has(caseId) || seenCaseIds.has(caseId)) {
      return false;
    }
    seenCaseIds.add(caseId);
  }

  return seenCaseIds.size === expectedSet.size;
}
