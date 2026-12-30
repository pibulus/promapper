/**
 * Shared Deno KV connection pool keyed by `DENO_KV_PATH`.
 *
 * Production runs with one `DENO_KV_PATH` (either unset on Deno Deploy or a
 * single SQLite path on CHONK), so PassportStore, CheckoutStore, and
 * durableBudget share a single underlying `Deno.Kv` handle instead of opening
 * three independent SQLite connections. Unit tests that switch `DENO_KV_PATH`
 * between `:memory:` and temp files remain isolated by path key.
 */

import { isProductionRuntime } from "@services/http.ts";

const kvByPath = new Map<string, Promise<Deno.Kv>>();

export interface SharedKvOptions {
  /** Throw in production if Deno KV cannot be opened. Defaults to false (fail open). */
  required?: boolean;
  /** Diagnostic log prefix tag. Defaults to "KV". */
  tag?: string;
}

/**
 * Return the process-shared `Deno.Kv` handle for the current `DENO_KV_PATH`.
 *
 * On failure, evicts the broken promise from the cache so subsequent requests
 * can recover from transient blips. When `required: true` in production
 * (`isProductionRuntime()`), throws; otherwise returns `null`.
 */
export async function getSharedKv(
  opts?: SharedKvOptions,
): Promise<Deno.Kv | null> {
  const path = Deno.env.get("DENO_KV_PATH") || "";
  const tag = opts?.tag ?? "KV";
  let pending: Promise<Deno.Kv> | undefined;
  try {
    pending = kvByPath.get(path);
    if (!pending) {
      pending = Deno.openKv(path || undefined);
      kvByPath.set(path, pending);
    }
    return await pending;
  } catch (err) {
    if (pending && kvByPath.get(path) === pending) {
      kvByPath.delete(path);
    }
    console.error(`[${tag}] Deno KV unavailable:`, err);
    if (opts?.required && isProductionRuntime()) {
      throw new Error(
        `Deno KV is required in production: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return null;
  }
}
