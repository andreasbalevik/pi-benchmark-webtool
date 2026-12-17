export async function apiGet<T = any>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(await errorText(res, path));
  return res.json();
}

export async function apiSend<T = any>(path: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await errorText(res, path));
  if (res.status === 204) return undefined as T;
  return res.json();
}

async function errorText(res: Response, path: string): Promise<string> {
  try {
    const data = await res.json();
    if (data?.error) return `${res.status}: ${data.error}`;
  } catch { /* fall through */ }
  return `${res.status} ${res.statusText} (${path})`;
}

export const artifactUrl = (executionId: string, artifactId: string) =>
  `/api/executions/${executionId}/artifacts/${artifactId}`;

export async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(await errorText(res, url));
  return res.text();
}
