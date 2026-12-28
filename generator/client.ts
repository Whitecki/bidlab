export type Outcome =
  | { kind: 'stored' }
  | { kind: 'rejected'; reason: string }
  | { kind: 'refused'; reason: string };

const TIMEOUT_MS = 60_000;

export async function call(api: string, method: string, path: string, headers: HeadersInit, body?: unknown): Promise<Response> {
  return fetch(new URL(path, api), {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

export async function describeFailure(response: Response): Promise<string> {
  const text = await response.text();
  try {
    return `HTTP ${response.status}: ${(JSON.parse(text) as { detail?: string }).detail ?? text}`;
  } catch {
    return `HTTP ${response.status}: ${text.slice(0, 200)}`;
  }
}

export async function sendMeasurement(api: string, apiKey: string, value: number, at: Date): Promise<Outcome> {
  const body = { value, timestamp: at.toISOString() };
  const response = await call(api, 'POST', '/api/measurements', { 'X-API-Key': apiKey }, body);
  if (response.status === 201) return { kind: 'stored' };
  const reason = await describeFailure(response);
  if (response.status === 422) return { kind: 'rejected', reason };
  if (response.status === 401) return { kind: 'refused', reason };
  throw new Error(`The API did not accept the measurement: ${reason}`);
}
