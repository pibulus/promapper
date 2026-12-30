/**
 * Shared server HTTP and runtime primitives for ProMapper API routes & services.
 *
 * Keeps runtime environment detection (Deno Deploy + CHONK self-hosted prod),
 * JSON responses, JSON errors, and leak-free AbortController timeouts in one
 * place so routes never drift on headers, prod guards, or timer cleanup.
 */

/**
 * True when running in a production deployment — either Deno Deploy
 * (`DENO_DEPLOYMENT_ID`) or self-hosted CHONK (`DENO_ENV=production`).
 */
export function isProductionRuntime(): boolean {
  return Boolean(Deno.env.get("DENO_DEPLOYMENT_ID")) ||
    Deno.env.get("DENO_ENV") === "production";
}

/**
 * Build a JSON `Response` with `Content-Type: application/json` by default.
 * Any caller-supplied headers are merged without clobbering the default
 * content type unless explicitly overridden.
 */
export function jsonResponse(
  body: unknown,
  status = 200,
  headers?: HeadersInit,
): Response {
  const resHeaders = new Headers(headers);
  if (!resHeaders.has("Content-Type")) {
    resHeaders.set("Content-Type", "application/json");
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: resHeaders,
  });
}

/**
 * Build a JSON error `Response` of the shape `{ error, ...extra }`.
 */
export function jsonError(
  error: string,
  status: number,
  extra?: Record<string, unknown>,
  headers?: HeadersInit,
): Response {
  return jsonResponse(
    extra ? { error, ...extra } : { error },
    status,
    headers,
  );
}

/**
 * Run an async operation bounded by an `AbortController` timeout.
 * The timeout handle is always cleared in `finally` so timers never leak.
 */
export async function withTimeout<T>(
  ms: number,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fn(ctrl.signal);
  } finally {
    clearTimeout(timer);
  }
}
