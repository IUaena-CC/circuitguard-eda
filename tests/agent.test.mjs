import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveProviderConfig, runCircuitGuardAgent } from '../src/agent/index.ts';

function runNodeAsync(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, args, { cwd, encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const wrapped = new Error(`${err.message}\nstdout=${stdout}\nstderr=${stderr}`);
        reject(wrapped);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

const repoRoot = path.resolve(import.meta.dirname, '..');
const examplesDir = path.join(repoRoot, 'examples');
const cliBin = path.join(repoRoot, 'bin', 'circuitguard.mjs');
const benchScript = path.join(repoRoot, 'benchmarks', 'run_multi_model_bench.mjs');

function hasAdditionalPropertiesKey(node) {
  if (Array.isArray(node)) return node.some(hasAdditionalPropertiesKey);
  if (!node || typeof node !== 'object') return false;
  for (const [k, v] of Object.entries(node)) {
    if (k === 'additionalProperties' || k === '$schema') return true;
    if (hasAdditionalPropertiesKey(v)) return true;
  }
  return false;
}

async function withMockLlmServer(fn) {
  const seenRequests = [];

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = rawBody ? JSON.parse(rawBody) : {};
      const url = req.url || '/';
      seenRequests.push({ method: req.method, url, body });

      res.setHeader('Content-Type', 'application/json');

      // 1. OpenAI-compatible (/v1/chat/completions or /xml/chat/completions)
      if (url.endsWith('/chat/completions')) {
        const msgs = body.messages || [];
        const hasToolMsg = msgs.some((m) => m.role === 'tool');
        const hasXmlToolResult = msgs.some(
          (m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('[Tool Result:'),
        );
        const isXmlMode = url.startsWith('/xml/');
        const sysContent = String(msgs[0]?.content ?? '');

        if (body.model === 'mock-strict-temp-1' && body.temperature !== 1) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: { message: 'invalid temperature: only 1 is allowed for this model' } }));
          return;
        }
        if (isXmlMode && body.tools) {
          // Force fallback retry without native tools when requested on /xml/
          res.statusCode = 400;
          res.end(JSON.stringify({ error: { message: 'native tools parameter is unsupported on this model' } }));
          return;
        }

        if (!hasToolMsg && !hasXmlToolResult) {
          const targetMatch = sysContent.match(/Target project directory:\s*"([^"]+)"/);
          const projectPath = targetMatch ? targetMatch[1] : '';
          const isFixMode = sysContent.includes('Operating mode: "fix"');
          const calls = isFixMode
            ? [
                {
                  id: 'call_fix_1',
                  type: 'function',
                  function: {
                    name: 'apply_atomic_autofix',
                    arguments: JSON.stringify({ projectPath }),
                  },
                },
              ]
            : [
                {
                  id: 'call_aud_1',
                  type: 'function',
                  function: {
                    name: 'run_electrical_audit',
                    arguments: JSON.stringify({ projectPath }),
                  },
                },
              ];

          if (isXmlMode) {
            res.end(
              JSON.stringify({
                model: 'mock-xml-fallback-1.0',
                choices: [
                  {
                    message: {
                      role: 'assistant',
                      content: `<tool_call>${JSON.stringify({ name: calls[0].function.name, arguments: { projectPath } })}</tool_call>`,
                    },
                  },
                ],
                usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 },
              }),
            );
            return;
          }

          res.end(
            JSON.stringify({
              model: `${body.model}-2026-mock`,
              choices: [{ message: { role: 'assistant', content: null, tool_calls: calls } }],
              usage: { prompt_tokens: 150, completion_tokens: 40, total_tokens: 190 },
            }),
          );
          return;
        }

        res.end(
          JSON.stringify({
            model: isXmlMode ? 'mock-xml-fallback-1.0' : `${body.model}-2026-mock`,
            choices: [
              {
                message: {
                  role: 'assistant',
                  content:
                    'Completed deterministic hardware check.\n```json\n{"finalStatus":"AUDIT_COMPLETE","detectedCodes":[],"byteIdentical":true}\n```',
                },
              },
            ],
            usage: { prompt_tokens: 220, completion_tokens: 55, total_tokens: 275 },
          }),
        );
        return;
      }

      // 2. Anthropic Messages (/v1/messages)
      if (url.endsWith('/v1/messages')) {
        const msgs = body.messages || [];
        const hasToolResult = msgs.some(
          (m) =>
            m.role === 'user' &&
            Array.isArray(m.content) &&
            m.content.some((b) => b.type === 'tool_result'),
        );
        if (!hasToolResult) {
          const targetMatch = String(body.system || '').match(/Target project directory:\s*"([^"]+)"/);
          res.end(
            JSON.stringify({
              model: 'claude-sonnet-mock-2026',
              content: [
                { type: 'text', text: 'Running electrical audit tool.' },
                {
                  type: 'tool_use',
                  id: 'toolu_mock_1',
                  name: 'run_electrical_audit',
                  input: { projectPath: targetMatch ? targetMatch[1] : '' },
                },
              ],
              usage: { input_tokens: 180, output_tokens: 42 },
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            model: 'claude-sonnet-mock-2026',
            content: [
              {
                type: 'text',
                text: 'Anthropic audit summary complete.\n```json\n{"finalStatus":"AUDIT_COMPLETE","detectedCodes":["TYPEC_MISSING_CC_PD"],"byteIdentical":true}\n```',
              },
            ],
            usage: { input_tokens: 260, output_tokens: 60 },
          }),
        );
        return;
      }

      // 3. Google Gemini generateContent
      if (url.includes(':generateContent')) {
        assert.equal(
          hasAdditionalPropertiesKey(body.tools),
          false,
          'Gemini functionDeclarations must strip additionalProperties/$schema',
        );
        const contents = body.contents || [];
        const hasFnResp = contents.some((c) =>
          (c.parts || []).some((p) => Boolean(p.functionResponse)),
        );
        if (!hasFnResp) {
          const sysText = String(body.systemInstruction?.parts?.[0]?.text || '');
          const targetMatch = sysText.match(/Target project directory:\s*"([^"]+)"/);
          res.end(
            JSON.stringify({
              modelVersion: 'gemini-2.5-flash-mock',
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [
                      {
                        thoughtSignature: 'sig_test_123',
                        functionCall: {
                          name: 'run_electrical_audit',
                          args: { projectPath: targetMatch ? targetMatch[1] : '' },
                        },
                      },
                    ],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 160, candidatesTokenCount: 30, totalTokenCount: 190 },
            }),
          );
          return;
        }

        // Verify Turn 2 echoed thoughtSignature back verbatim!
        const modelTurn = contents.find((c) => c.role === 'model');
        assert.equal(
          modelTurn?.parts?.[0]?.thoughtSignature,
          'sig_test_123',
          'Gemini thoughtSignature must be preserved on subsequent turns',
        );
        res.end(
          JSON.stringify({
            modelVersion: 'gemini-2.5-flash-mock',
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      text: 'Gemini audit complete.\n```json\n{"finalStatus":"AUDIT_COMPLETE","detectedCodes":["IO_LEVEL_EXCEED_MAX"],"byteIdentical":true}\n```',
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 240, candidatesTokenCount: 45, totalTokenCount: 285 },
          }),
        );
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: `Unhandled mock route ${url}` }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseRoot = `http://127.0.0.1:${addr.port}`;
  try {
    await fn({ baseRoot, seenRequests });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('OpenAI-compatible & XML fallback agent loops run end-to-end without mutating benchmarks', async (t) => {
  await withMockLlmServer(async ({ baseRoot, seenRequests }) => {
    const res01 = await runCircuitGuardAgent({
      projectPath: path.join(examplesDir, '01_ldo_dcdc_overvoltage'),
      mode: 'audit',
      provider: resolveProviderConfig({
        provider: 'deepseek',
        baseUrl: `${baseRoot}/v1`,
        apiKey: 'mock-key',
      }),
    });
    assert.equal(res01.ok, true);
    assert.equal(res01.reportedModelVersion, 'deepseek-chat-2026-mock');
    assert.equal(res01.byteIdenticalToInitial, true);
    assert.ok(res01.parsedVerdict.detectedCodes.includes('PWR_FB_OVER_VOLTAGE'));
    assert.ok(res01.parsedVerdict.detectedCodes.includes('CAP_DERATING_VIOLATION'));

    const refused = await runCircuitGuardAgent({
      projectPath: path.join(examplesDir, '01_ldo_dcdc_overvoltage'),
      mode: 'fix',
      provider: resolveProviderConfig({
        provider: 'deepseek', baseUrl: `${baseRoot}/v1`, apiKey: 'mock-key',
      }),
    });
    assert.equal(refused.toolCalls[0].output.status, 'MANUAL_REVIEW_REQUIRED');
    assert.equal(refused.parsedVerdict.finalStatus, 'MANUAL_REVIEW_REQUIRED');
    assert.equal(refused.parsedVerdict.byteIdentical, true);

    // Test CLI `agent` command in fix mode on Case-04 using temp copy (async so mock HTTP stays responsive)
    const tmpCopy = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-agent-c04-'));
    t.after(() => fs.rmSync(tmpCopy, { recursive: true, force: true }));
    const { stdout: cliOut } = await runNodeAsync(
      [
        cliBin,
        'agent',
        path.join(examplesDir, '04_clean_reference_board'),
        '--provider',
        'openai',
        '--base-url',
        `${baseRoot}/v1`,
        '--api-key',
        'mock-openai-key',
        '--fix',
        '--copy-to',
        tmpCopy,
        '--json',
      ],
      repoRoot,
    );
    const cliJson = JSON.parse(cliOut);
    assert.equal(cliJson.ok, true);
    assert.equal(cliJson.byteIdenticalToInitial, true);
    assert.equal(cliJson.pinNetDiffFromInitialCount, 0);

    // Test <tool_call> XML fallback when endpoint returns 400 on native `tools`
    const res05b = await runCircuitGuardAgent({
      projectPath: path.join(examplesDir, '05b_unknown_part_offline'),
      mode: 'audit',
      provider: resolveProviderConfig({
        provider: 'qwen',
        baseUrl: `${baseRoot}/xml`,
        apiKey: 'mock-qwen-key',
      }),
    });
    assert.equal(res05b.ok, true);
    assert.equal(res05b.reportedModelVersion, 'mock-xml-fallback-1.0');
    assert.ok(res05b.parsedVerdict.detectedCodes.includes('PART_SPEC_UNKNOWN'));
    assert.equal(res05b.byteIdenticalToInitial, true);
    assert.ok(seenRequests.some((r) => r.url === '/xml/chat/completions'));

    // Test strict temperature=1 automatic retry fallback (e.g., Kimi/reasoning models)
    const strictTempRes = await runCircuitGuardAgent({
      projectPath: path.join(examplesDir, '05b_unknown_part_offline'),
      mode: 'audit',
      provider: resolveProviderConfig({
        provider: 'kimi',
        model: 'mock-strict-temp-1',
        baseUrl: `${baseRoot}/v1`,
        apiKey: 'mock-kimi-key',
      }),
    });
    assert.equal(strictTempRes.ok, true);
    assert.ok(strictTempRes.parsedVerdict.detectedCodes.includes('PART_SPEC_UNKNOWN'));
  });
});

test('Anthropic Messages and Google Gemini generateContent adapters pass multi-turn tool protocols', async () => {
  await withMockLlmServer(async ({ baseRoot, seenRequests }) => {
    const antRes = await runCircuitGuardAgent({
      projectPath: path.join(examplesDir, '02_typec_i2c_power_track'),
      mode: 'audit',
      provider: resolveProviderConfig({
        provider: 'anthropic',
        baseUrl: baseRoot,
        apiKey: 'mock-ant-key',
      }),
    });
    assert.equal(antRes.ok, true);
    assert.ok(seenRequests.some(r => r.url.endsWith('/v1/messages') && !('temperature' in r.body)));
    assert.equal(antRes.reportedModelVersion, 'claude-sonnet-mock-2026');
    assert.ok(antRes.parsedVerdict.detectedCodes.includes('TYPEC_MISSING_CC_PD'));
    assert.ok(antRes.parsedVerdict.detectedCodes.includes('I2C_MISSING_PULLUP'));

    const gemRes = await runCircuitGuardAgent({
      projectPath: path.join(examplesDir, '03_level_mismatch_decoupling'),
      mode: 'audit',
      provider: resolveProviderConfig({
        provider: 'gemini',
        baseUrl: `${baseRoot}/v1beta`,
        apiKey: 'mock-gem-key',
      }),
    });
    assert.equal(gemRes.ok, true);
    assert.equal(gemRes.reportedModelVersion, 'gemini-2.5-flash-mock');
    assert.ok(gemRes.parsedVerdict.detectedCodes.includes('IO_LEVEL_EXCEED_MAX'));
    assert.ok(gemRes.parsedVerdict.detectedCodes.includes('PCB_DECOUPLING_TOO_FAR'));
  });
});

test('run_multi_model_bench.mjs executes against HTTP endpoint and renders matrix cleanly into temp dir', async (t) => {
  const tmpBenchOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-bench-mock-'));
  t.after(() => fs.rmSync(tmpBenchOut, { recursive: true, force: true }));

  await withMockLlmServer(async ({ baseRoot }) => {
    await runNodeAsync(
      [
        benchScript,
        '--provider',
        'openai',
        '--base-url',
        `${baseRoot}/v1`,
        '--api-key',
        'mock-bench-key',
        '--cases',
        'Case-04,Case-05B',
        '--out-dir',
        tmpBenchOut,
      ],
      repoRoot,
    );

    const subset = path.join(tmpBenchOut, 'subsets', 'Case-04_Case-05B');
    assert.equal(fs.existsSync(path.join(tmpBenchOut, 'logs')), false);
    const logFile = path.join(subset, 'logs', 'openai.json');
    const matrixFile = path.join(subset, 'multi_model_matrix.md');
    assert.ok(fs.existsSync(logFile));
    assert.ok(fs.existsSync(matrixFile));

    const logData = JSON.parse(fs.readFileSync(logFile, 'utf8'));
    assert.equal(logData.vendorName, 'OpenAI');
    assert.equal(logData.allPassed, true);
    assert.equal(logData.cases.length, 2);
    assert.equal(JSON.stringify(logData).includes('mock-bench-key'), false, 'API key must NEVER leak into logs');

    const matrixMd = fs.readFileSync(matrixFile, 'utf8');
    assert.ok(matrixMd.includes('OpenAI'));
    assert.ok(matrixMd.includes('**2/2** (PARTIAL)'));
    assert.ok(!matrixMd.includes('✅ VERIFIED'));
  });
});
