/**
 * Shared client-side download & audio extension helpers.
 *
 * Always appends the hidden anchor to `document.body` before clicking, then
 * removes it and revokes the object URL in `finally` — fixes Firefox and iOS
 * Safari ignoring detached-anchor `.click()` calls.
 */

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  try {
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function audioExtForMime(
  mimeType: string,
): "m4a" | "ogg" | "wav" | "webm" {
  const normalized = (mimeType || "").toLowerCase();
  if (normalized.includes("mp4") || normalized.includes("m4a")) return "m4a";
  if (normalized.includes("ogg")) return "ogg";
  if (normalized.includes("wav")) return "wav";
  return "webm";
}
