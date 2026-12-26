// Small HTTP client for https://api.deadlock-api.com.
// No dependencies: it uses the standard fetch, so it runs the same in Node 20+
// and in the Tauri app's webview (the API sends `Access-Control-Allow-Origin: *`).

export const DEFAULT_BASE_URL = "https://api.deadlock-api.com";

export type QueryValue = string | number | boolean | null | undefined | readonly (string | number)[];
export type Query = Record<string, QueryValue>;

export interface ClientOptions {
  baseUrl?: string;
  /** Optional API key, sent as X-API-Key. Not needed for normal use. */
  apiKey?: string;
  /** Per-request timeout in ms. Analytics queries can take a while. */
  timeoutMs?: number;
  /** Retries for 429 / 503 / network errors. */
  maxRetries?: number;
  /** How long to keep responses in memory (ms). The API itself caches analytics for 1 hour. */
  cacheTtlMs?: number;
  /** Injected for tests. Defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Injected for tests. */
  now?: () => number;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly url: string,
    readonly body?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Builds a query string. Arrays become comma separated lists, as the API expects. Empty values are skipped. */
export function toQueryString(query: Query = {}): string {
  const params = new URLSearchParams();
  for (const key of Object.keys(query).sort()) {
    const value = query[key];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      params.set(key, value.join(","));
    } else {
      params.set(key, String(value));
    }
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

/** Turns Node's vague "fetch failed" into the underlying reason (DNS, refused, TLS, timeout...). */
export function describeNetworkError(err: unknown, timeoutMs: number): string {
  if (err instanceof Error && err.name === "AbortError") return `timed out after ${timeoutMs} ms`;
  const cause = err instanceof Error ? (err.cause as { code?: string; message?: string } | undefined) : undefined;
  const code = cause?.code ?? "";
  const known: Record<string, string> = {
    ENOTFOUND: "DNS lookup failed (no internet, or the domain is blocked)",
    ECONNREFUSED: "connection refused",
    ECONNRESET: "connection reset (a proxy or firewall may be blocking it)",
    ETIMEDOUT: "connection timed out",
    UND_ERR_CONNECT_TIMEOUT: "connection timed out",
  };
  if (known[code]) return `${known[code]} [${code}]`;
  if (cause?.message) return `${cause.message}${code ? ` [${code}]` : ""}`;
  return err instanceof Error ? err.message : String(err);
}

function retryAfterMs(res: Response, attempt: number): number {
  const header = res.headers.get("retry-after");
  const seconds = header ? Number(header) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
  return Math.min(1000 * 2 ** attempt, 8000);
}

export class DeadlockApiClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly cacheTtlMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly cache = new Map<string, { at: number; value: Promise<unknown> }>();

  constructor(options: ClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 3;
    this.cacheTtlMs = options.cacheTtlMs ?? 10 * 60_000;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = options.now ?? Date.now;
  }

  url(path: string, query?: Query): string {
    return `${this.baseUrl}${path.startsWith("/") ? "" : "/"}${path}${toQueryString(query)}`;
  }

  /** GET a JSON endpoint. Identical requests share one in-flight promise and a short-lived cache. */
  get<T>(path: string, query?: Query, opts: { cache?: boolean } = {}): Promise<T> {
    const url = this.url(path, query);
    const useCache = opts.cache !== false && this.cacheTtlMs > 0;
    if (useCache) {
      const hit = this.cache.get(url);
      if (hit && this.now() - hit.at < this.cacheTtlMs) return hit.value as Promise<T>;
    }
    const value = this.fetchJson<T>(url);
    if (useCache) {
      this.cache.set(url, { at: this.now(), value });
      // Don't keep failed requests in the cache.
      value.catch(() => this.cache.delete(url));
    }
    return value;
  }

  clearCache(): void {
    this.cache.clear();
  }

  private async fetchJson<T>(url: string): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      let res: Response;
      try {
        const headers: Record<string, string> = { accept: "application/json" };
        if (this.apiKey) headers["x-api-key"] = this.apiKey;
        res = await this.fetchImpl(url, { headers, signal: controller.signal });
      } catch (err) {
        clearTimeout(timer);
        lastError = err;
        if (attempt < this.maxRetries) {
          await this.sleep(Math.min(1000 * 2 ** attempt, 8000));
          continue;
        }
        throw new ApiError(`Can't reach ${new URL(url).host}: ${describeNetworkError(err, this.timeoutMs)}`, 0, url);
      }
      clearTimeout(timer);

      if (res.ok) return (await res.json()) as T;

      // 429: too many requests. 503: database busy. Both say when to come back.
      if ((res.status === 429 || res.status === 503) && attempt < this.maxRetries) {
        await this.sleep(retryAfterMs(res, attempt));
        continue;
      }
      const body = await res.text().catch(() => "");
      let detail = body.slice(0, 300);
      try {
        const parsed = JSON.parse(body) as { detail?: string; title?: string; error?: string };
        detail = parsed.detail ?? parsed.title ?? parsed.error ?? detail;
      } catch {
        // body was not JSON
      }
      // 504 means the query hit the server's time limit: retrying won't help, narrowing the filters will.
      const hint = res.status === 504 ? " (query too heavy: narrow the time range or filters)" : "";
      throw new ApiError(`HTTP ${res.status} from ${url}: ${detail}${hint}`, res.status, url, body);
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}
