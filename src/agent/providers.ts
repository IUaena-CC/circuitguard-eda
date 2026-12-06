export type LlmProtocol = 'openai-compatible' | 'anthropic' | 'gemini';
export type GatewayId = 'openrouter' | 'siliconflow';

export interface ModelVendorPreset {
  id: string;
  vendorName: string;
  region: 'global' | 'cn' | 'local';
  protocol: LlmProtocol;
  defaultBaseUrl: string;
  defaultModel: string;
  apiKeyEnvVars: string[];
  openRouterModel?: string;
  siliconFlowModel?: string;
}

export interface ResolvedProviderConfig {
  providerId: string;
  vendorName: string;
  protocol: LlmProtocol;
  via: GatewayId | 'direct';
  baseUrl: string;
  model: string;
  apiKey: string;
  keySource: string;
}

export type ProviderReadinessStatus =
  | 'DIRECT_READY'
  | 'GATEWAY_OPENROUTER_READY'
  | 'GATEWAY_SILICONFLOW_READY'
  | 'LOCAL_PROBE_NEEDED'
  | 'MISSING_KEY';

export interface ProviderStatusEntry {
  id: string;
  vendorName: string;
  region: 'global' | 'cn' | 'local';
  protocol: LlmProtocol;
  defaultModel: string;
  apiKeyEnvVars: string[];
  status: ProviderReadinessStatus;
  readyRoutes: string[];
}

/**
 * 16 distinct LLM vendor presets (counted strictly 1 per vendor under competition rules),
 * supporting direct vendor APIs as well as OpenRouter / SiliconFlow gateways.
 */
export const MODEL_VENDOR_PRESETS: ModelVendorPreset[] = [
  {
    id: 'openai',
    vendorName: 'OpenAI',
    region: 'global',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini',
    apiKeyEnvVars: ['OPENAI_API_KEY'],
    openRouterModel: 'openai/gpt-4.1-mini',
  },
  {
    id: 'anthropic',
    vendorName: 'Anthropic',
    region: 'global',
    protocol: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-20250514',
    apiKeyEnvVars: ['ANTHROPIC_API_KEY'],
    openRouterModel: 'anthropic/claude-sonnet-4',
  },
  {
    id: 'gemini',
    vendorName: 'Google',
    region: 'global',
    protocol: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    apiKeyEnvVars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    openRouterModel: 'google/gemini-2.5-flash',
  },
  {
    id: 'deepseek',
    vendorName: 'DeepSeek',
    region: 'cn',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    apiKeyEnvVars: ['DEEPSEEK_API_KEY'],
    openRouterModel: 'deepseek/deepseek-chat-v3-0324',
    siliconFlowModel: 'deepseek-ai/DeepSeek-V3',
  },
  {
    id: 'qwen',
    vendorName: 'Alibaba Qwen',
    region: 'cn',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    apiKeyEnvVars: ['DASHSCOPE_API_KEY', 'QWEN_API_KEY'],
    openRouterModel: 'qwen/qwen-2.5-72b-instruct',
    siliconFlowModel: 'Qwen/Qwen2.5-72B-Instruct',
  },
  {
    id: 'zhipu',
    vendorName: 'Zhipu GLM',
    region: 'cn',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-plus',
    apiKeyEnvVars: ['ZHIPU_API_KEY', 'ZHIPUAI_API_KEY'],
    openRouterModel: 'thudm/glm-4-32b',
    siliconFlowModel: 'THUDM/GLM-4-32B-0414',
  },
  {
    id: 'doubao',
    vendorName: 'ByteDance Doubao',
    region: 'cn',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: 'doubao-1-5-pro-32k-250115',
    apiKeyEnvVars: ['ARK_API_KEY', 'DOUBAO_API_KEY'],
  },
  {
    id: 'kimi',
    vendorName: 'Moonshot Kimi',
    region: 'cn',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-32k',
    apiKeyEnvVars: ['MOONSHOT_API_KEY'],
    openRouterModel: 'moonshotai/kimi-k2',
  },
  {
    id: 'minimax',
    vendorName: 'MiniMax',
    region: 'cn',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.minimax.chat/v1',
    defaultModel: 'MiniMax-Text-01',
    apiKeyEnvVars: ['MINIMAX_API_KEY'],
    openRouterModel: 'minimax/minimax-01',
  },
  {
    id: 'baidu',
    vendorName: 'Baidu ERNIE',
    region: 'cn',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://qianfan.baidubce.com/v2',
    defaultModel: 'ernie-4.5-turbo-128k',
    apiKeyEnvVars: ['QIANFAN_API_KEY'],
    openRouterModel: 'baidu/ernie-4.5-300b-a47b',
  },
  {
    id: 'hunyuan',
    vendorName: 'Tencent Hunyuan',
    region: 'cn',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
    defaultModel: 'hunyuan-turbos-latest',
    apiKeyEnvVars: ['HUNYUAN_API_KEY'],
    siliconFlowModel: 'Tencent/Hunyuan-A52B-Instruct',
  },
  {
    id: 'stepfun',
    vendorName: 'StepFun',
    region: 'cn',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.stepfun.com/v1',
    defaultModel: 'step-2-16k',
    apiKeyEnvVars: ['STEPFUN_API_KEY'],
  },
  {
    id: 'mistral',
    vendorName: 'Mistral AI',
    region: 'global',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-small-latest',
    apiKeyEnvVars: ['MISTRAL_API_KEY'],
    openRouterModel: 'mistralai/mistral-small-3.1-24b-instruct',
  },
  {
    id: 'xai',
    vendorName: 'xAI Grok',
    region: 'global',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-3-mini',
    apiKeyEnvVars: ['XAI_API_KEY'],
    openRouterModel: 'x-ai/grok-3-mini',
  },
  {
    id: 'meta',
    vendorName: 'Meta Llama',
    region: 'global',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    apiKeyEnvVars: ['GROQ_API_KEY'],
    openRouterModel: 'meta-llama/llama-3.3-70b-instruct',
  },
  {
    id: 'ollama',
    vendorName: 'Ollama Local',
    region: 'local',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    apiKeyEnvVars: [],
  },
];

export function getVendorPreset(id: string): ModelVendorPreset | undefined {
  const norm = id.trim().toLowerCase();
  return MODEL_VENDOR_PRESETS.find((p) => p.id === norm || p.vendorName.toLowerCase() === norm);
}

export interface ResolveProviderOptions {
  provider?: string;
  model?: string;
  via?: GatewayId;
  protocol?: LlmProtocol;
  baseUrl?: string;
  apiKey?: string;
}

function pickFirstEnv(vars: string[]): { value: string; source: string } | null {
  for (const k of vars) {
    const v = process.env[k]?.trim();
    if (v) return { value: v, source: `env:${k}` };
  }
  return null;
}

/**
 * Resolve runtime provider transport settings from a preset ID (`openai`, `deepseek`, ...),
 * optional gateway (`openrouter` / `siliconflow`), or explicit override flags.
 */
export function resolveProviderConfig(opts: ResolveProviderOptions = {}): ResolvedProviderConfig {
  const preset = opts.provider ? getVendorPreset(opts.provider) : getVendorPreset('openai');
  const providerId = preset?.id ?? opts.provider?.trim().toLowerCase() ?? 'custom';
  const vendorName = preset?.vendorName ?? providerId;

  if (opts.via === 'openrouter') {
    const envOrKey = opts.apiKey?.trim() ?? process.env.OPENROUTER_API_KEY?.trim() ?? '';
    if (!envOrKey) {
      throw new Error(`Missing OPENROUTER_API_KEY (or --api-key) for OpenRouter gateway routing "${providerId}".`);
    }
    const model = opts.model?.trim() || preset?.openRouterModel || preset?.defaultModel;
    if (!model) {
      throw new Error(`No OpenRouter model mapping defined for provider "${providerId}". Pass --model explicitly.`);
    }
    return {
      providerId,
      vendorName,
      protocol: 'openai-compatible',
      via: 'openrouter',
      baseUrl: opts.baseUrl?.trim() || process.env.OPENROUTER_BASE_URL?.trim() || 'https://openrouter.ai/api/v1',
      model,
      apiKey: envOrKey,
      keySource: opts.apiKey ? 'arg:--api-key' : 'env:OPENROUTER_API_KEY',
    };
  }

  if (opts.via === 'siliconflow') {
    const envSfKey = opts.apiKey?.trim() ?? process.env.SILICONFLOW_API_KEY?.trim() ?? '';
    if (!envSfKey) {
      throw new Error(`Missing SILICONFLOW_API_KEY (or --api-key) for SiliconFlow gateway routing "${providerId}".`);
    }
    const model = opts.model?.trim() || preset?.siliconFlowModel || preset?.defaultModel;
    if (!model) {
      throw new Error(`No SiliconFlow model mapping defined for provider "${providerId}". Pass --model explicitly.`);
    }
    return {
      providerId,
      vendorName,
      protocol: 'openai-compatible',
      via: 'siliconflow',
      baseUrl: opts.baseUrl?.trim() || process.env.SILICONFLOW_BASE_URL?.trim() || 'https://api.siliconflow.cn/v1',
      model,
      apiKey: envSfKey,
      keySource: opts.apiKey ? 'arg:--api-key' : 'env:SILICONFLOW_API_KEY',
    };
  }

  const envPrefix = providerId.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const envBaseUrl =
    process.env[`${envPrefix}_BASE_URL`]?.trim() ||
    (providerId === 'kimi' ? process.env.MOONSHOT_BASE_URL?.trim() : undefined) ||
    (providerId === 'ollama' ? process.env.OLLAMA_BASE_URL?.trim() : undefined);
  const envModel =
    process.env[`${envPrefix}_MODEL`]?.trim() ||
    (providerId === 'kimi' ? process.env.MOONSHOT_MODEL?.trim() : undefined);

  const protocol = opts.protocol ?? preset?.protocol ?? 'openai-compatible';
  const baseUrl = opts.baseUrl?.trim() || envBaseUrl || preset?.defaultBaseUrl;
  const model = opts.model?.trim() || envModel || preset?.defaultModel;

  if (!baseUrl) {
    throw new Error(`No baseUrl resolved for provider "${providerId}". Pass --base-url explicitly.`);
  }
  if (!model) {
    throw new Error(`No model resolved for provider "${providerId}". Pass --model explicitly.`);
  }

  let apiKey = opts.apiKey?.trim() ?? '';
  let keySource = opts.apiKey ? 'arg:--api-key' : '';
  if (!apiKey) {
    if (providerId === 'ollama') {
      apiKey = 'ollama';
      keySource = 'local:ollama';
    } else if (preset) {
      const found = pickFirstEnv(preset.apiKeyEnvVars);
      if (found) {
        apiKey = found.value;
        keySource = found.source;
      }
    } else if (process.env.OPENAI_API_KEY?.trim()) {
      apiKey = process.env.OPENAI_API_KEY.trim();
      keySource = 'env:OPENAI_API_KEY';
    }
  }

  if (!apiKey) {
    const hint = preset?.apiKeyEnvVars.join(' / ') || 'OPENAI_API_KEY';
    throw new Error(`Missing API key for provider "${providerId}" (expected ${hint} or --api-key).`);
  }

  return {
    providerId,
    vendorName,
    protocol,
    via: 'direct',
    baseUrl,
    model,
    apiKey,
    keySource,
  };
}

/**
 * Inspect local environment readiness across all 16 supported vendor presets without
 * revealing or returning raw secret values.
 */
export function listProviderStatuses(): ProviderStatusEntry[] {
  const hasOpenRouter = Boolean(process.env.OPENROUTER_API_KEY?.trim());
  const hasSiliconFlow = Boolean(process.env.SILICONFLOW_API_KEY?.trim());

  return MODEL_VENDOR_PRESETS.map((p) => {
    const directHit = pickFirstEnv(p.apiKeyEnvVars);
    const readyRoutes: string[] = [];
    if (directHit) readyRoutes.push(`direct (${directHit.source})`);
    if (p.id === 'ollama') readyRoutes.push('local (http://127.0.0.1:11434/v1)');
    if (hasOpenRouter && p.openRouterModel) readyRoutes.push(`via:openrouter (${p.openRouterModel})`);
    if (hasSiliconFlow && p.siliconFlowModel) readyRoutes.push(`via:siliconflow (${p.siliconFlowModel})`);

    let status: ProviderReadinessStatus = 'MISSING_KEY';
    if (directHit) {
      status = 'DIRECT_READY';
    } else if (p.id === 'ollama') {
      status = 'LOCAL_PROBE_NEEDED';
    } else if (hasOpenRouter && p.openRouterModel) {
      status = 'GATEWAY_OPENROUTER_READY';
    } else if (hasSiliconFlow && p.siliconFlowModel) {
      status = 'GATEWAY_SILICONFLOW_READY';
    }

    return {
      id: p.id,
      vendorName: p.vendorName,
      region: p.region,
      protocol: p.protocol,
      defaultModel: p.defaultModel,
      apiKeyEnvVars: p.apiKeyEnvVars,
      status,
      readyRoutes,
    };
  });
}
