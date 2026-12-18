import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { ToolDefinition } from '../tools/registry.ts';
import type { ResolvedProviderConfig } from './providers.ts';

export interface NormalizedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type NormalizedTurnMessage =
  | { role: 'user'; content: string }
  | {
      role: 'assistant';
      content: string;
      toolCalls: NormalizedToolCall[];
      rawGeminiParts?: unknown[];
    }
  | {
      role: 'tool';
      toolCallId: string;
      toolName: string;
      content: string;
      isError?: boolean;
    };

export interface LlmTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface LlmTurnResponse {
  assistantText: string;
  toolCalls: NormalizedToolCall[];
  reportedModel: string;
  usage: LlmTokenUsage;
  rawGeminiParts?: unknown[];
}

function safeParseJsonObj(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return {};
}

/**
 * Parse embedded `<tool_call>{...}</tool_call>` or fenced `tool_call` JSON blocks
 * returned by open models or gateways that do not support native tool_calls fields.
 */
export function parseEmbeddedToolCalls(text: string): NormalizedToolCall[] {
  if (!text) return [];
  const calls: NormalizedToolCall[] = [];
  const patterns = [
    /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi,
    /```tool_call\s*([\s\S]*?)\s*```/gi,
  ];

  let idx = 1;
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      try {
        const parsed = JSON.parse(m[1].trim()) as {
          name?: unknown;
          arguments?: unknown;
          args?: unknown;
        };
        if (typeof parsed.name === 'string' && parsed.name.trim()) {
          calls.push({
            id: `xml_tc_${idx++}`,
            name: parsed.name.trim(),
            arguments: safeParseJsonObj(parsed.arguments ?? parsed.args ?? {}),
          });
        }
      } catch {
        // ignore malformed fallback snippet
      }
    }
    if (calls.length > 0) break;
  }
  return calls;
}

/**
 * Recursively remove JSON Schema properties rejected by Google Gemini `functionDeclarations`
 * (`additionalProperties`, `$schema`).
 */
export function stripAdditionalProperties(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => stripAdditionalProperties(item));
  }
  if (!node || typeof node !== 'object') {
    return node;
  }
  const obj = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'additionalProperties' || k === '$schema') continue;
    out[k] = stripAdditionalProperties(v);
  }
  return out;
}

async function singleHttpRequest(
  urlStr: string,
  init: RequestInit,
  timeoutMs: number,
  redirectDepth = 0,
): Promise<{ status: number; text: string }> {
  const parsed = new URL(urlStr);
  const isHttps = parsed.protocol === 'https:';
  const bodyBuf =
    typeof init.body === 'string'
      ? Buffer.from(init.body, 'utf8')
      : Buffer.alloc(0);

  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string>),
    Connection: 'close',
  };
  if (bodyBuf.length > 0) {
    headers['Content-Length'] = String(bodyBuf.length);
  }

  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (!settled) {
        settled = true;
        fn();
      }
    };

    const transport = isHttps ? https : http;
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: init.method || 'GET',
        headers,
        agent: false,
        ...(isHttps && net.isIP(parsed.hostname) === 0
          ? { servername: parsed.hostname }
          : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        if (
          location &&
          [301, 302, 307, 308].includes(status) &&
          redirectDepth < 3
        ) {
          res.resume();
          let nextUrl: string;
          try {
            const next = new URL(location, parsed);
            if (next.origin !== parsed.origin) throw new Error('Cross-origin model redirect blocked');
            nextUrl = next.toString();
          } catch {
            done(() => resolve({ status: 400, text: 'Invalid or cross-origin model redirect' }));
            return;
          }
          singleHttpRequest(nextUrl, init, timeoutMs, redirectDepth + 1).then(
            (r) => done(() => resolve(r)),
            (e) => done(() => reject(e)),
          );
          return;
        }

        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on('end', () => {
          done(() =>
            resolve({
              status,
              text: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        });
        res.on('error', (err) => {
          done(() => reject(err));
        });
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(
        Object.assign(new Error(`HTTP socket timeout after ${timeoutMs}ms`), {
          code: 'ETIMEDOUT',
        }),
      );
    });
    req.on('error', (err) => {
      done(() => reject(err));
    });

    if (bodyBuf.length > 0) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

function formatNetworkError(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    return code ? `${err.message} (${code})` : err.message;
  }
  return String(err);
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  timeoutMs = 180_000,
): Promise<{ status: number; text: string }> {
  const safeUrl = url.replace(/([?&]key=)[^&]+/gi, '$1***');
  let lastErr: unknown;
  for (let attempt = 0; attempt < 7; attempt++) {
    try {
      const resp = await singleHttpRequest(url, init, timeoutMs);
      if (
        (resp.status === 429 || (resp.status >= 500 && resp.status <= 504)) &&
        attempt < 6 && !/model_not_found|AccessDenied\.Unpurchased/i.test(resp.text)
      ) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        continue;
      }
      return resp;
    } catch (err) {
      lastErr = err;
      if (attempt < 6) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
  }
  throw new Error(
    `HTTP request failed after retries (${safeUrl}): ${formatNetworkError(lastErr)}`,
  );
}

function buildTextToolFallbackInstruction(tools: ToolDefinition[]): string {
  const summaries = tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.inputSchema,
  }));
  return (
    '\n\n[Tool Calling Fallback Protocol]\n' +
    'Native function calling is disabled for this endpoint. Whenever you need to call a tool, ' +
    'output one or more XML blocks of the exact form:\n' +
    '<tool_call>{"name":"<tool_name>","arguments":{...}}</tool_call>\n' +
    'Available tools JSON:\n' +
    JSON.stringify(summaries)
  );
}

async function callOpenAiCompatible(
  config: ResolvedProviderConfig,
  systemPrompt: string,
  messages: NormalizedTurnMessage[],
  tools: ToolDefinition[],
  timeoutMs?: number,
): Promise<LlmTurnResponse> {
  const base = config.baseUrl.replace(/\/+$/, '');
  const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${config.apiKey}`,
  };
  if (config.via === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/IUaena-CC/circuitguard-eda';
    headers['X-Title'] = 'CircuitGuard-EDA';
  }

  const mapMessages = (includeSystemFallback: boolean) => {
    const out: Array<Record<string, unknown>> = [
      {
        role: 'system',
        content: includeSystemFallback
          ? `${systemPrompt}${buildTextToolFallbackInstruction(tools)}`
          : systemPrompt,
      },
    ];
    for (const msg of messages) {
      if (msg.role === 'user') {
        out.push({ role: 'user', content: msg.content });
      } else if (msg.role === 'assistant') {
        if (msg.toolCalls.length > 0 && !includeSystemFallback) {
          out.push({
            role: 'assistant',
            // Empty string rather than null satisfies stricter DeepSeek/Moonshot/GLM schemas
            content: msg.content || '',
            tool_calls: msg.toolCalls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: {
                name: tc.name,
                arguments: JSON.stringify(tc.arguments ?? {}),
              },
            })),
          });
        } else {
          out.push({ role: 'assistant', content: msg.content || '' });
        }
      } else if (msg.role === 'tool') {
        if (includeSystemFallback) {
          out.push({
            role: 'user',
            content: `[Tool Result: ${msg.toolName}]\n${msg.content}`,
          });
        } else {
          out.push({
            role: 'tool',
            tool_call_id: msg.toolCallId,
            content: msg.content,
          });
        }
      }
    }
    return out;
  };

  const defaultTemp = /^(kimi-k[23]|o[134]\b|gpt-5|deepseek-reasoner)/i.test(config.model) ? 1 : 0.1;

  const makePayload = (
    useNativeTools: boolean,
    tempOverride?: number | null,
  ): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      model: config.model,
      messages: mapMessages(!useNativeTools),
    };
    if (tempOverride !== null) {
      body.temperature = tempOverride ?? defaultTemp;
    }
    if (useNativeTools && tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        },
      }));
      body.tool_choice = 'auto';
    }
    return body;
  };

  let activeTempOverride: number | null | undefined = undefined;
  let useNativeTools = tools.length > 0;
  let res = await fetchWithRetry(
    endpoint,
    { method: 'POST', headers, body: JSON.stringify(makePayload(useNativeTools, activeTempOverride)) },
    timeoutMs,
  );

  // Automatic fallback if an endpoint restricts temperature (e.g. Kimi k2.5/k3 requires temperature=1)
  if (res.status === 400 && /temperature/i.test(res.text)) {
    activeTempOverride = /only\s+1\b/i.test(res.text) ? 1 : null;
    res = await fetchWithRetry(
      endpoint,
      { method: 'POST', headers, body: JSON.stringify(makePayload(useNativeTools, activeTempOverride)) },
      timeoutMs,
    );
  }

  // Automatic fallback if an endpoint rejects native `tools` field with HTTP 400
  if (
    res.status === 400 &&
    useNativeTools &&
    /tool|function|unsupported|not support/i.test(res.text)
  ) {
    useNativeTools = false;
    res = await fetchWithRetry(
      endpoint,
      { method: 'POST', headers, body: JSON.stringify(makePayload(false, activeTempOverride)) },
      timeoutMs,
    );
  }

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`OpenAI-compatible API error HTTP ${res.status}: ${res.text.slice(0, 600)}`);
  }

  const json = JSON.parse(res.text) as {
    model?: string;
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: string | Record<string, unknown> };
        }>;
      };
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };

  const message = json.choices?.[0]?.message;
  if (!message) {
    throw new Error(`Unexpected OpenAI-compatible response payload: ${res.text.slice(0, 400)}`);
  }

  const assistantText = typeof message.content === 'string' ? message.content : '';
  const nativeCalls: NormalizedToolCall[] = (message.tool_calls ?? [])
    .filter((tc) => typeof tc.function?.name === 'string' && tc.function.name.trim())
    .map((tc, idx) => ({
      id: tc.id || `tc_${Date.now()}_${idx + 1}`,
      name: tc.function!.name!.trim(),
      arguments: safeParseJsonObj(tc.function?.arguments),
    }));

  const toolCalls =
    nativeCalls.length > 0 ? nativeCalls : parseEmbeddedToolCalls(assistantText);

  const promptTokens = Number(json.usage?.prompt_tokens ?? 0);
  const completionTokens = Number(json.usage?.completion_tokens ?? 0);
  const totalTokens = Number(json.usage?.total_tokens ?? promptTokens + completionTokens);

  return {
    assistantText,
    toolCalls,
    reportedModel: json.model || config.model,
    usage: { promptTokens, completionTokens, totalTokens },
  };
}

async function callAnthropicMessages(
  config: ResolvedProviderConfig,
  systemPrompt: string,
  messages: NormalizedTurnMessage[],
  tools: ToolDefinition[],
  timeoutMs?: number,
): Promise<LlmTurnResponse> {
  const base = config.baseUrl.replace(/\/+$/, '');
  const endpoint = base.endsWith('/messages')
    ? base
    : base.endsWith('/v1')
      ? `${base}/messages`
      : `${base}/v1/messages`;

  const formattedMessages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === 'user') {
      formattedMessages.push({ role: 'user', content: msg.content });
    } else if (msg.role === 'assistant') {
      const blocks: Array<Record<string, unknown>> = [];
      if (msg.content) {
        blocks.push({ type: 'text', text: msg.content });
      }
      for (const tc of msg.toolCalls) {
        blocks.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.name,
          input: tc.arguments ?? {},
        });
      }
      formattedMessages.push({
        role: 'assistant',
        content: blocks.length > 0 ? blocks : [{ type: 'text', text: '' }],
      });
    } else if (msg.role === 'tool') {
      // Coalesce consecutive tool results from the same turn into a single user message
      const toolResults: Array<Record<string, unknown>> = [];
      let j = i;
      while (j < messages.length && messages[j].role === 'tool') {
        const tm = messages[j] as Extract<NormalizedTurnMessage, { role: 'tool' }>;
        toolResults.push({
          type: 'tool_result',
          tool_use_id: tm.toolCallId,
          content: tm.content,
          is_error: Boolean(tm.isError),
        });
        j++;
      }
      i = j - 1;
      formattedMessages.push({ role: 'user', content: toolResults });
    }
  }

  const payload = {
    model: config.model,
    max_tokens: 4096,
    // Some Messages models accept only the server default.
    system: systemPrompt,
    messages: formattedMessages,
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema,
    })),
  };

  const res = await fetchWithRetry(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(payload),
    },
    timeoutMs,
  );

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Anthropic API error HTTP ${res.status}: ${res.text.slice(0, 600)}`);
  }

  const json = JSON.parse(res.text) as {
    model?: string;
    content?: Array<{
      type?: string;
      text?: string;
      id?: string;
      name?: string;
      input?: Record<string, unknown>;
    }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };

  const blocks = json.content ?? [];
  const textParts: string[] = [];
  const toolCalls: NormalizedToolCall[] = [];
  for (const b of blocks) {
    if (b.type === 'text' && typeof b.text === 'string') {
      textParts.push(b.text);
    } else if (b.type === 'tool_use' && typeof b.name === 'string') {
      toolCalls.push({
        id: b.id || `ant_tc_${toolCalls.length + 1}`,
        name: b.name,
        arguments: safeParseJsonObj(b.input),
      });
    }
  }

  const promptTokens = Number(json.usage?.input_tokens ?? 0);
  const completionTokens = Number(json.usage?.output_tokens ?? 0);

  return {
    assistantText: textParts.join('\n'),
    toolCalls,
    reportedModel: json.model || config.model,
    usage: {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
    },
  };
}

async function callGeminiGenerateContent(
  config: ResolvedProviderConfig,
  systemPrompt: string,
  messages: NormalizedTurnMessage[],
  tools: ToolDefinition[],
  timeoutMs?: number,
): Promise<LlmTurnResponse> {
  const base = config.baseUrl.replace(/\/+$/, '');
  const modelPath = config.model.startsWith('models/') ? config.model : `models/${config.model}`;
  const rawEndpoint = base.includes(':generateContent')
    ? base
    : `${base}/${modelPath}:generateContent`;
  const url = `${rawEndpoint}?key=${encodeURIComponent(config.apiKey)}`;

  const contents: Array<{ role: 'user' | 'model'; parts: unknown[] }> = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: msg.content }] });
    } else if (msg.role === 'assistant') {
      if (msg.rawGeminiParts && msg.rawGeminiParts.length > 0) {
        // Echo raw parts verbatim so Gemini `thoughtSignature` fields are preserved
        contents.push({ role: 'model', parts: msg.rawGeminiParts });
      } else {
        const parts: unknown[] = [];
        if (msg.content) parts.push({ text: msg.content });
        for (const tc of msg.toolCalls) {
          parts.push({ functionCall: { name: tc.name, args: tc.arguments ?? {} } });
        }
        contents.push({ role: 'model', parts: parts.length > 0 ? parts : [{ text: '' }] });
      }
    } else if (msg.role === 'tool') {
      const fnParts: unknown[] = [];
      let j = i;
      while (j < messages.length && messages[j].role === 'tool') {
        const tm = messages[j] as Extract<NormalizedTurnMessage, { role: 'tool' }>;
        let respPayload: unknown = tm.content;
        try {
          respPayload = JSON.parse(tm.content);
        } catch {
          respPayload = { text: tm.content };
        }
        fnParts.push({
          functionResponse: {
            name: tm.toolName,
            response: { result: respPayload },
          },
        });
        j++;
      }
      i = j - 1;
      contents.push({ role: 'user', parts: fnParts });
    }
  }

  const payload = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents,
    tools:
      tools.length > 0
        ? [
            {
              functionDeclarations: tools.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: stripAdditionalProperties(t.inputSchema),
              })),
            },
          ]
        : undefined,
    generationConfig: {
      temperature: 0.1,
    },
  };

  const res = await fetchWithRetry(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    timeoutMs,
  );

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Gemini API error HTTP ${res.status}: ${res.text.slice(0, 600)}`);
  }

  const json = JSON.parse(res.text) as {
    modelVersion?: string;
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string;
          functionCall?: { name?: string; args?: Record<string, unknown> };
          thoughtSignature?: string;
        }>;
      };
    }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    };
  };

  const rawParts = json.candidates?.[0]?.content?.parts ?? [];
  const textParts: string[] = [];
  const toolCalls: NormalizedToolCall[] = [];
  for (const p of rawParts) {
    if (typeof p.text === 'string') {
      textParts.push(p.text);
    }
    if (p.functionCall && typeof p.functionCall.name === 'string') {
      toolCalls.push({
        id: `gem_fc_${toolCalls.length + 1}`,
        name: p.functionCall.name,
        arguments: safeParseJsonObj(p.functionCall.args),
      });
    }
  }

  const promptTokens = Number(json.usageMetadata?.promptTokenCount ?? 0);
  const completionTokens = Number(json.usageMetadata?.candidatesTokenCount ?? 0);
  const totalTokens = Number(json.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens);

  return {
    assistantText: textParts.join('\n'),
    toolCalls,
    reportedModel: json.modelVersion || config.model,
    usage: { promptTokens, completionTokens, totalTokens },
    rawGeminiParts: rawParts,
  };
}

/**
 * Execute a single LLM turn across any supported protocol (`openai-compatible`, `anthropic`, `gemini`).
 */
export async function invokeLlmTurn(
  config: ResolvedProviderConfig,
  systemPrompt: string,
  messages: NormalizedTurnMessage[],
  tools: ToolDefinition[],
  timeoutMs = 180_000,
): Promise<LlmTurnResponse> {
  if (config.protocol === 'anthropic') {
    return callAnthropicMessages(config, systemPrompt, messages, tools, timeoutMs);
  }
  if (config.protocol === 'gemini') {
    return callGeminiGenerateContent(config, systemPrompt, messages, tools, timeoutMs);
  }
  return callOpenAiCompatible(config, systemPrompt, messages, tools, timeoutMs);
}
