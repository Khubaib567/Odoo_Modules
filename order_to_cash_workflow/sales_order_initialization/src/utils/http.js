import { HttpError } from './errors.js';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function httpJson(
  url,
  { method = 'GET', headers = {}, body, dispatcher, timeoutMs = 30000, retries = 2 } = {}
) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method,
      headers,
      ...(dispatcher && { dispatcher }),
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (res.status === 429 && attempt < retries) {
      await sleep(Number(res.headers.get('retry-after') || 2) * 1000);
      continue;
    }
    if (!res.ok) {
      throw new HttpError(`${method} ${new URL(url).pathname} -> HTTP ${res.status}`, {
        status: res.status,
        body: data,
      });
    }
    return { data, headers: res.headers, status: res.status };
  }
}
