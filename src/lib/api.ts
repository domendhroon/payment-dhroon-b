export interface ApiRequestOptions {
  method?: string;
  token?: string | null;
  body?: unknown;
}

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  options: ApiRequestOptions = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(path, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    let message = String(data.message || data.error || `HTTP ${res.status}`);
    if (!data.message && data.details && typeof data.details === 'object') {
      const details = data.details as { fieldErrors?: Record<string, string[]> };
      const firstField = Object.entries(details.fieldErrors || {}).find(
        ([, errs]) => Array.isArray(errs) && errs.length > 0
      );
      if (firstField) {
        message = `${firstField[0]}: ${firstField[1][0]}`;
      }
    }
    throw new ApiError(res.status, String(data.error || 'REQUEST_FAILED'), message);
  }
  return data as T;
}

export function formatMinor(minor: number | null | undefined, currency = 'BDT'): string {
  const value = Number(minor || 0) / 100;
  return `${currency} ${value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
