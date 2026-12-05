import type { Readable, Writable } from 'node:stream';
import { CIRCUITGUARD_TOOLS, getToolByName, type ToolDefinition } from '../tools/registry.ts';

export const MCP_SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'] as const;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

/**
 * Dependency-free Model Context Protocol (MCP) JSON-RPC 2.0 server exposing CircuitGuard's
 * 12 deterministic hardware audit and transactional auto-fix tools.
 */
export class CircuitGuardMcpServer {
  private readonly tools: ToolDefinition[];
  private readonly serverVersion = '0.1.0';

  constructor(tools: ToolDefinition[] = CIRCUITGUARD_TOOLS) {
    this.tools = tools;
  }

  async handleMessage(msg: unknown): Promise<JsonRpcResponse | null> {
    if (!msg || typeof msg !== 'object') {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    const req = msg as Partial<JsonRpcRequest>;
    const hasId = req.id !== undefined && req.id !== null;
    const id = hasId ? (req.id as string | number) : null;

    if (typeof req.method !== 'string') {
      if (!hasId) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Invalid JSON-RPC method' },
      };
    }

    // Notifications without an id do not expect a reply
    if (!hasId || req.method.startsWith('notifications/')) {
      if (!hasId) return null;
    }

    if (req.method === 'initialize') {
      const requestedVer =
        req.params && typeof req.params.protocolVersion === 'string'
          ? req.params.protocolVersion
          : '2024-11-05';
      const protocolVersion = (MCP_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(
        requestedVer,
      )
        ? requestedVer
        : '2024-11-05';
      return {
        jsonrpc: '2.0',
        id: id ?? 0,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'circuitguard-mcp',
            version: this.serverVersion,
          },
        },
      };
    }

    if (req.method === 'ping') {
      return { jsonrpc: '2.0', id: id ?? 0, result: {} };
    }

    if (req.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id: id ?? 0,
        result: {
          tools: this.tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        },
      };
    }

    if (req.method === 'tools/call') {
      const toolName =
        req.params && typeof req.params.name === 'string' ? req.params.name : '';
      const toolArgs =
        req.params &&
        req.params.arguments &&
        typeof req.params.arguments === 'object'
          ? (req.params.arguments as Record<string, unknown>)
          : {};

      const tool = getToolByName(toolName);
      if (!tool) {
        return {
          jsonrpc: '2.0',
          id: id ?? 0,
          error: { code: -32602, message: `Unknown tool: ${toolName}` },
        };
      }

      try {
        const result = await tool.execute(toolArgs);
        return {
          jsonrpc: '2.0',
          id: id ?? 0,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(result, null, 2),
              },
            ],
            isError: false,
          },
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          jsonrpc: '2.0',
          id: id ?? 0,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ error: message }, null, 2),
              },
            ],
            isError: true,
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id: id ?? 0,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  }
}

type FrameMode = 'jsonl' | 'content-length';

function writeFramedResponse(
  output: Writable,
  mode: FrameMode,
  response: JsonRpcResponse,
): void {
  const json = JSON.stringify(response);
  if (mode === 'content-length') {
    const byteLen = Buffer.byteLength(json, 'utf8');
    output.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
  } else {
    output.write(`${json}\n`);
  }
}

/**
 * Start a stdio MCP JSON-RPC 2.0 server supporting both standard newline-delimited
 * JSON-RPC and `Content-Length` framed transports.
 */
export function startStdioMcpServer(
  input: Readable = process.stdin,
  output: Writable = process.stdout,
  server: CircuitGuardMcpServer = new CircuitGuardMcpServer(),
): Promise<void> {
  return new Promise((resolve) => {
    let buffer = Buffer.alloc(0);
    let queue: Promise<void> = Promise.resolve();
    let ended = false;

    const enqueueFrame = (rawJson: string, mode: FrameMode) => {
      queue = queue
        .then(async () => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(rawJson);
          } catch {
            writeFramedResponse(output, mode, {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32700, message: 'Parse error' },
            });
            return;
          }
          const resp = await server.handleMessage(parsed);
          if (resp) {
            writeFramedResponse(output, mode, resp);
          }
        })
        .catch((err) => {
          process.stderr.write(`[circuitguard-mcp] internal error: ${String(err)}\n`);
        });
    };

    const drainBuffer = () => {
      while (buffer.length > 0) {
        // Trim leading CR/LF between messages cleanly
        let leading = 0;
        while (leading < buffer.length && (buffer[leading] === 0x0d || buffer[leading] === 0x0a)) {
          leading++;
        }
        if (leading > 0) {
          buffer = buffer.subarray(leading);
          if (buffer.length === 0) break;
        }

        const headPreview = buffer.subarray(0, Math.min(32, buffer.length)).toString('ascii');
        if (/^Content-Length\s*:/i.test(headPreview)) {
          let headerEnd = buffer.indexOf('\r\n\r\n');
          let delimLen = 4;
          if (headerEnd === -1) {
            headerEnd = buffer.indexOf('\n\n');
            delimLen = 2;
          }
          if (headerEnd === -1) break; // wait for complete header

          const headerStr = buffer.subarray(0, headerEnd).toString('ascii');
          const lenMatch = headerStr.match(/Content-Length\s*:\s*(\d+)/i);
          if (!lenMatch) {
            buffer = buffer.subarray(headerEnd + delimLen);
            continue;
          }
          const contentLen = Number(lenMatch[1]);
          const bodyStart = headerEnd + delimLen;
          if (buffer.length < bodyStart + contentLen) break; // wait for complete body

          const body = buffer.subarray(bodyStart, bodyStart + contentLen).toString('utf8');
          buffer = buffer.subarray(bodyStart + contentLen);
          enqueueFrame(body, 'content-length');
        } else {
          const nlIdx = buffer.indexOf(0x0a);
          if (nlIdx === -1) break; // wait for newline
          const line = buffer.subarray(0, nlIdx).toString('utf8').replace(/\r$/, '').trim();
          buffer = buffer.subarray(nlIdx + 1);
          if (line.length > 0) {
            enqueueFrame(line, 'jsonl');
          }
        }
      }
    };

    input.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      buffer = Buffer.concat([buffer, buf]);
      drainBuffer();
    });

    input.on('end', () => {
      ended = true;
      // Process any trailing JSONL payload without final newline
      const rem = buffer.toString('utf8').trim();
      if (rem.length > 0 && !/^Content-Length\s*:/i.test(rem)) {
        buffer = Buffer.alloc(0);
        enqueueFrame(rem, 'jsonl');
      }
      queue.finally(() => {
        if (ended) resolve();
      });
    });

    input.resume();
  });
}
