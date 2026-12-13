import crypto from 'node:crypto';

export const DEFAULT_JLC_OPEN_ENDPOINT = 'https://open-api.jlc.com';

export interface JlcOpenConfig {
  appId: string;
  accessKey: string;
  secretKey: string;
  endpoint: string;
  timeoutMs?: number;
}

export interface PcbOrderTechnical {
  plateType: number;
  stencilLayer: number | string;
  stencilLength: number;
  stencilWidth: number;
  stencilCounts: number;
  stencilPly: number;
  cuprumThickness: number;
  insideCuprumThickness?: number;
  stencilNumber?: number;
  stencilType?: 'stencilOne' | 'stencilTwo' | 'stencilThree';
  adornColor?: string;
  charFontColor?: string;
  adornPut?: string;
  adornPutGoldThickness?: number;
  minHoleServiceCode?: number;
  adornBestrow?: string;
  testProduct: string;
  packType?: 'jlc_pack' | 'white_pack';
  testCodeOutside?: 'yes' | 'no';
  acheiveTimeType?: string;
}

export interface PcbOnlinePriceRequest {
  invoice?: string;
  receiptDelivery?: string;
  orderTechnical: PcbOrderTechnical;
}

export interface PcbServicePriceItem {
  serviceCode: string;
  serviceName: string;
  serviceMoney: number;
}

export interface PcbOnlinePriceData {
  expressMoney?: number | null;
  internetPayTotalMoney?: number | null;
  isSpecial?: string | null;
  stencilMoney?: number | null;
  spellMoney?: number | null;
  adornPutMoney?: number | null;
  projectMoney?: number | null;
  testMoney?: number | null;
  fillMoney?: number | null;
  achieveMoney?: number | null;
  charFontColor?: number | null;
  cuprumThicknessMoney?: number | null;
  bigBoardMoney?: number | null;
  specialMoney?: number | null;
  specialProcessMoney?: number | null;
  orderWeight?: number | null;
  taxMoney?: number | null;
  servicePriceList?: PcbServicePriceItem[] | null;
  adornBestrowMoney?: number | null;
  surchargeMoney?: number | null;
  stencilDeductMoney?: number | null;
  [key: string]: unknown;
}

export interface SmtComponentPriceTier {
  componentId?: number;
  componentCode: string;
  startNumber: number;
  endNumber: number;
  productPrice: number;
}

export interface SmtComponentInfoItem {
  componentId?: number;
  componentCode: string;
  componentName?: string | null;
  componentType?: string | null;
  componentModel?: string | null;
  componentSpecification?: string | null;
  componentBrand?: string | null;
  encapsulationNumber?: number | null;
  stockNum?: number | null;
  paramTextAll?: string | null;
  smtComponentPriceInfoVOList?: SmtComponentPriceTier[] | null;
  [key: string]: unknown;
}

export interface SmtSearchResultItem {
  componentCode: string;
  componentSpecification?: string | null;
  componentModel?: string | null;
}

export interface SmtSearchResponse {
  totalPages: number;
  totalRows: number;
  pageNum?: number;
  pageSize?: number;
  data: SmtSearchResultItem[];
}

interface JlcEnvelope<T> {
  code?: number;
  message?: string | null;
  success?: boolean;
  successful?: boolean;
  data?: T;
}

const NONCE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/**
 * Resolve JLC Open Platform credentials from environment variables.
 * Returns null cleanly when credentials are not configured.
 */
export function resolveJlcOpenConfig(env: NodeJS.ProcessEnv = process.env): JlcOpenConfig | null {
  const appId = (env.JLC_OPEN_APP_ID ?? '').trim();
  const accessKey = (env.JLC_OPEN_ACCESS_KEY ?? '').trim();
  const secretKey = (env.JLC_OPEN_SECRET_KEY ?? '').trim();
  if (!appId || !accessKey || !secretKey) {
    return null;
  }
  const rawEndpoint = (env.JLC_OPEN_ENDPOINT ?? DEFAULT_JLC_OPEN_ENDPOINT).trim();
  const endpoint = rawEndpoint.replace(/\/+$/, '') || DEFAULT_JLC_OPEN_ENDPOINT;
  return { appId, accessKey, secretKey, endpoint };
}

/**
 * Generate a 32-char alphanumeric nonce matching JLC NonceKit.createNonce(32).
 */
export function createJopNonce(length = 32): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += NONCE_ALPHABET[bytes[i] % NONCE_ALPHABET.length];
  }
  return out;
}

/**
 * Build the exact 5-line string-to-sign expected by JLC SignAuthorization.java:
 * METHOD\nPATH_AND_QUERY\nTIMESTAMP\nNONCE\nRAW_BODY\n
 */
export function buildJopStringToSign(
  method: string,
  pathAndQuery: string,
  timestamp: string,
  nonce: string,
  rawBody = '',
): string {
  const normalizedMethod = method.trim().toUpperCase();
  const normalizedPath = pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`;
  return `${normalizedMethod}\n${normalizedPath}\n${timestamp}\n${nonce}\n${rawBody}\n`;
}

/**
 * Compute base64(HMAC-SHA256(secretKey, stringToSign)) with UTF-8 encoding.
 */
export function signJopRequest(secretKey: string, stringToSign: string): string {
  return crypto
    .createHmac('sha256', Buffer.from(secretKey, 'utf8'))
    .update(Buffer.from(stringToSign, 'utf8'))
    .digest('base64');
}

/**
 * Format the JLC Open Platform Authorization header:
 * JOP appid="...",accesskey="...",timestamp="...",nonce="...",signature="..."
 */
export function buildJopAuthorizationHeader(params: {
  appId: string;
  accessKey: string;
  secretKey: string;
  method: string;
  pathAndQuery: string;
  rawBody?: string;
  timestamp?: string;
  nonce?: string;
}): { header: string; timestamp: string; nonce: string; signature: string; stringToSign: string } {
  const timestamp = params.timestamp ?? Math.floor(Date.now() / 1000).toString();
  const nonce = params.nonce ?? createJopNonce(32);
  const rawBody = params.rawBody ?? '';
  const stringToSign = buildJopStringToSign(params.method, params.pathAndQuery, timestamp, nonce, rawBody);
  const signature = signJopRequest(params.secretKey, stringToSign);
  const header = `JOP appid="${params.appId}",accesskey="${params.accessKey}",timestamp="${timestamp}",nonce="${nonce}",signature="${signature}"`;
  return { header, timestamp, nonce, signature, stringToSign };
}

/**
 * Zero-dependency HTTPS client for approved read-only JLC Open Platform APIs.
 */
export class JlcOpenClient {
  private readonly config: JlcOpenConfig;

  constructor(config: JlcOpenConfig) {
    if (!config.endpoint.startsWith('http://') && !config.endpoint.startsWith('https://')) {
      throw new Error(`Invalid JLC Open endpoint: ${config.endpoint}`);
    }
    this.config = {
      ...config,
      endpoint: config.endpoint.replace(/\/+$/, ''),
      timeoutMs: config.timeoutMs ?? 20_000,
    };
  }

  /**
   * Execute a signed JSON POST request against a JLC Open Platform path.
   */
  async post<T>(apiPath: string, payload: unknown): Promise<T> {
    const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
    const rawBody = JSON.stringify(payload ?? {});

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 450));
      }
      const auth = buildJopAuthorizationHeader({
        appId: this.config.appId,
        accessKey: this.config.accessKey,
        secretKey: this.config.secretKey,
        method: 'POST',
        pathAndQuery: normalizedPath,
        rawBody,
      });

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
      try {
        const res = await fetch(`${this.config.endpoint}${normalizedPath}`, {
          method: 'POST',
          headers: {
            Authorization: auth.header,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: rawBody,
          signal: controller.signal,
        });

        const text = await res.text();
        let parsed: JlcEnvelope<T>;
        try {
          parsed = JSON.parse(text) as JlcEnvelope<T>;
        } catch {
          throw new Error(`JLC Open API ${normalizedPath} returned non-JSON (${res.status}): ${text.slice(0, 200)}`);
        }

        const traceId = res.headers.get('j-trace-id') ?? res.headers.get('J-Trace-ID');
        const explicitFailure = parsed.success === false || parsed.successful === false;
        const okFlag =
          !explicitFailure &&
          (parsed.code === 200 || parsed.success === true || parsed.successful === true);
        if (res.ok && okFlag) {
          return parsed.data as T;
        }

        const msg = parsed.message || `HTTP ${res.status} / code=${parsed.code ?? 'unknown'}`;
        lastErr = new Error(
          `JLC Open API ${normalizedPath} failed: ${msg}${traceId ? ` (J-Trace-ID: ${traceId})` : ''}`,
        );
        // Retry once on rate-limit / transient 5xx responses
        if (attempt === 0 && (res.status === 429 || res.status >= 500 || /频繁|limit|qps/i.test(msg))) {
          continue;
        }
        throw lastErr;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        const causeCode =
          err && typeof err === 'object' && 'cause' in err && err.cause && typeof err.cause === 'object' && 'code' in err.cause
            ? String((err.cause as { code?: unknown }).code ?? '')
            : '';
        const isTransientNet =
          /fetch failed|econnreset|etimedout|epipe|und_err_socket/i.test(msg) ||
          /^(?:ECONNRESET|ETIMEDOUT|EPIPE|UND_ERR_SOCKET)$/i.test(causeCode);
        if (attempt === 0 && isTransientNet) {
          lastErr = err instanceof Error ? err : new Error(msg);
          continue;
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr ?? new Error(`JLC Open API ${normalizedPath} failed`);
  }

  /**
   * Query live PCB prototyping price via POST /pcb/onlinePrice/get.
   */
  async getPcbOnlinePrice(req: PcbOnlinePriceRequest): Promise<PcbOnlinePriceData> {
    return this.post<PcbOnlinePriceData>('/pcb/onlinePrice/get', req);
  }

  /**
   * Batch query SMT component stock, tiered pricing, and paramTextAll by LCSC codes.
   * Automatically chunks large BOM lists into batches of 50.
   */
  async selectComponentsByCodes(codes: string[]): Promise<SmtComponentInfoItem[]> {
    const cleaned = Array.from(
      new Set(
        codes
          .map((c) => c.trim().toUpperCase())
          .filter((c) => /^C\d+$/.test(c)),
      ),
    );
    if (cleaned.length === 0) return [];

    const out: SmtComponentInfoItem[] = [];
    const batchSize = 50;
    for (let i = 0; i < cleaned.length; i += batchSize) {
      const chunk = cleaned.slice(i, i + batchSize);
      const data = await this.post<SmtComponentInfoItem[]>(
        '/smtOpenApi/smtComponent/selectComponentInfoByCodes',
        { componentCodeList: chunk },
      );
      if (Array.isArray(data)) {
        out.push(...data);
      }
    }
    return out;
  }

  /**
   * Search SMT-mountable parts by keyword via POST /smtOpenApi/order/selectComponentInfo.
   */
  async searchSmtComponents(
    queryString: string,
    pageNum = 1,
    pageSize = 20,
  ): Promise<SmtSearchResponse> {
    const raw = await this.post<Record<string, unknown>>(
      '/smtOpenApi/order/selectComponentInfo',
      { queryString, pageNum, pageSize },
    );
    // Live gateway returns PageInfo `{ list, total, pages }`; docs/mocks also use `{ data, totalRows, totalPages }`.
    const rows = Array.isArray(raw?.list)
      ? (raw.list as SmtSearchResultItem[])
      : Array.isArray(raw?.data)
        ? (raw.data as SmtSearchResultItem[])
        : [];
    return {
      totalPages: Number(raw?.pages ?? raw?.totalPages ?? 0),
      totalRows: Number(raw?.total ?? raw?.totalRows ?? rows.length),
      pageNum: Number(raw?.pageNum ?? pageNum),
      pageSize: Number(raw?.pageSize ?? pageSize),
      data: rows,
    };
  }
}
