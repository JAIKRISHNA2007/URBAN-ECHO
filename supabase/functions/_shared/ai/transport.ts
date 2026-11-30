export type ProviderCode =
  | 'provider_quota'
  | 'provider_timeout'
  | 'provider_unavailable'
  | 'provider_rejected'
  | 'invalid_output'
  | 'invalid_json'
  | 'provider_config';
export class ProviderError extends Error {
  constructor(
    readonly code: ProviderCode,
    readonly retryable = false,
  ) {
    super(code);
  }
}

async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new ProviderError('invalid_output');
  const decoder = new TextDecoder();
  let content = '',
    size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 128 * 1024) {
        await reader.cancel();
        throw new ProviderError('invalid_output');
      }
      content += decoder.decode(value, { stream: true });
    }
    try {
      return JSON.parse(content + decoder.decode());
    } catch {
      throw new ProviderError('invalid_output');
    }
  } finally {
    reader.releaseLock();
  }
}

export async function postJson(
  url: string,
  headers: Record<string, string>,
  payload: unknown,
  transport: typeof fetch,
  quota?: RequestQuota,
  tokens = 0,
) {
  quota?.reserve(tokens);
  const signal = AbortSignal.timeout(10_000);
  try {
    const response = await transport(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429) {
        quota?.throttle(response.headers.get('retry-after'));
        throw new ProviderError('provider_quota', true);
      }
      if (response.status === 408 || response.status >= 500)
        throw new ProviderError('provider_unavailable', true);
      throw new ProviderError('provider_rejected');
    }
    return await readJson(response);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (
      signal.aborted ||
      (error instanceof DOMException &&
        ['TimeoutError', 'AbortError'].includes(error.name))
    )
      throw new ProviderError('provider_timeout', true);
    throw new ProviderError('provider_unavailable', true);
  }
}

// Reservations happen synchronously before I/O so overlapping jobs share the same budget.
// Keep failed and timed-out requests charged. A provider may already have processed them.
export class RequestQuota {
  private calls: { at: number; tokens: number }[] = [];
  private blockedUntil = 0;
  constructor(
    private limits: { rpm: number; rpd: number; tpm?: number; tpd?: number },
    private now = Date.now,
  ) {}
  canReserve(tokens: number) {
    const time = this.now();
    this.calls = this.calls.filter((call) => call.at > time - 86_400_000);
    const minute = this.calls.filter((call) => call.at > time - 60_000);
    const exceeds = (
      calls: typeof minute,
      requests: number,
      tokenLimit = Infinity,
    ) =>
      calls.length >= requests ||
      calls.reduce((sum, c) => sum + c.tokens, tokens) > tokenLimit;
    return !(
      time < this.blockedUntil ||
      exceeds(minute, this.limits.rpm, this.limits.tpm) ||
      exceeds(this.calls, this.limits.rpd, this.limits.tpd)
    );
  }
  reserve(tokens: number) {
    if (!this.canReserve(tokens))
      throw new ProviderError('provider_quota', true);
    this.calls.push({ at: this.now(), tokens });
  }
  throttle(retryAfter: string | null) {
    const now = this.now();
    const value = retryAfter?.trim();
    const until =
      value && /^\d+(\.\d+)?$/.test(value)
        ? now + Number(value) * 1000
        : Date.parse(value ?? '');
    this.blockedUntil = Math.max(
      this.blockedUntil,
      Number.isFinite(until) && until > now ? until : now + 60_000,
    );
  }
}
