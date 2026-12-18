import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isVerifiedRun } from '../benchmarks/evidence.mjs';

// Verify an immutable archive. A partial rerun never counts as a complete first run.
const revision = '0780eaf';
const root = path.resolve(import.meta.dirname, '../benchmarks', revision);
const ids = ['anthropic','deepseek','gemini','hunyuan','kimi','minimax','openai','qwen','stepfun','xai','zhipu'];
const expected = ['Case-01','Case-01B','Case-02','Case-03','Case-04','Case-05A','Case-05B'];
const read = (phase, id) => JSON.parse(fs.readFileSync(path.join(root, phase, id + '.json'), 'utf8'));
const vendors = new Set();
const results = [];
for (const id of ids) {
  const first = read('first', id);
  const failed = first.cases.filter(c => !c.passed);
  const blocked = failed.length === expected.length && failed.every(c =>
    c.toolCalls.length === 0 && c.summary.includes('HTTP 403'));
  const retry = failed.length && !blocked ? read('retest', id) : null;
  for (const log of [first, retry].filter(Boolean)) {
    assert.equal(log.gitCommit, revision);
    assert.equal(log.providerId, id);
    for (const field of ['vendorName','protocol','via','configuredModel','reportedModelVersion','toolScope']) {
      assert.ok(log[field] && log[field] === first[field], id + ' ' + field);
    }
    const scope = log === first ? expected : failed.map(c => c.caseId);
    assert.deepEqual(log.cases.map(c => c.caseId), scope);
    assert.equal(log.allPassed, log.cases.every(c => c.passed === true));
    if (log.allPassed) assert.ok(isVerifiedRun(log, scope));
    for (const c of log.cases) {
      assert.equal(typeof c.passed, 'boolean');
      if (log === retry) assert.equal(c.folder, failed.find(f => f.caseId === c.caseId).folder);
      if (!c.passed) continue;
      assert.ok(c.turnsUsed > 0 && c.toolCalls.some(t => !t.isError));
      assert.equal(c.reportedModelVersion, log.reportedModelVersion);
      if (['Case-01B','Case-02','Case-03','Case-05A'].includes(c.caseId)) {
        const fix = c.toolCalls.filter(t => t.toolName === 'apply_atomic_autofix').at(-1);
        assert.equal(fix?.status, c.caseId === 'Case-05A' ? 'ROLLBACK_SAFE' : 'FIXED_VERIFIED');
        assert.equal(fix.isError, false);
      }
      if (['Case-01','Case-04','Case-05A','Case-05B'].includes(c.caseId)) assert.equal(c.byteIdenticalToInitial, true);
    }
  }
  assert.ok(!vendors.has(first.vendorName));
  vendors.add(first.vendorName);
  const firstPass = expected.length - failed.length;
  const recovered = retry?.cases.filter(c => c.passed).length ?? 0;
  results.push({id, vendor:first.vendorName, model:blocked ? first.configuredModel : first.reportedModelVersion,
    protocol:first.protocol, route:first.via, blocked, firstPass, recovered, passed:firstPass + recovered});
}
const summary = {
  revision, expected, firstPass: results.reduce((n,r) => n + r.firstPass, 0),
  passed: results.reduce((n,r) => n + r.passed, 0), total: results.length * expected.length,
  complete: results.filter(r => r.passed === expected.length).length, results,
};
console.log(JSON.stringify(summary, null, 2));
