/** Only the paper colour belongs to the shared Sketch Pad scene. Element
 * styles live on the elements; viewport pan and tools belong to each viewer. */
export function sharedWhiteboardAppState(
  value: unknown,
): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const background = (value as Record<string, unknown>).viewBackgroundColor;
  return typeof background === "string" && /^#[0-9a-fA-F]{6}$/.test(background)
    ? { viewBackgroundColor: background }
    : {};
}
