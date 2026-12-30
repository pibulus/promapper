/**
 * Toast Notification Utility
 *
 * Provides user feedback for actions like copy, save, errors
 * Ported from SvelteKit version with improvements
 */

import { soundError } from "./sound.ts";

export type ToastType = "success" | "error" | "info" | "warning";

interface ToastOptions {
  message: string;
  type?: ToastType;
  duration?: number;
}

/**
 * Shows a toast notification with icon and styling
 */
export function showToast(
  message: string,
  type: ToastType = "success",
  duration: number = 3000,
): HTMLElement | null {
  if (typeof window === "undefined") return null;

  if (type === "error") soundError();

  // Soft Neo Toybrut palette: luminous warm paper surfaces + warm near-black
  // ink + chunky 2px ink border (zero muddy brown/ochre, zero stark #fff/#000).
  const config: Record<
    ToastType,
    { icon: string; bg: string; iconColor: string }
  > = {
    success: {
      icon: "fa-check-circle",
      bg: "#ddf7ea",
      iconColor: "#1f8a5b",
    },
    error: {
      icon: "fa-exclamation-circle",
      bg: "#ffdce4",
      iconColor: "#d63d6a",
    },
    info: {
      icon: "fa-info-circle",
      bg: "#e0efff",
      iconColor: "#2b6de0",
    },
    warning: {
      icon: "fa-exclamation-triangle",
      bg: "#fff1c9",
      iconColor: "#c96f0e",
    },
  };
  const { icon, bg, iconColor } = config[type];

  const toast = buildToastShell(message, icon, bg, iconColor, type);
  document.body.appendChild(toast);

  // Auto-remove after duration
  setTimeout(() => dismissToast(toast), duration);

  return toast;
}

/**
 * Shows a toast with a clickable "Undo" button. Used for reversible destructive
 * actions (delete conversation, merge topic, clear done, etc.). Clicking Undo
 * runs `onUndo`, cancels the auto-dismiss, and removes the toast immediately.
 * Returns a handle to dismiss it programmatically.
 *
 * Styled as "warning" so it reads as "heads up, this happened" rather than a
 * green success. Longer default lifetime (6s) since the user has to react.
 */
export function showUndoToast(
  message: string,
  onUndo: () => void,
  duration: number = 6000,
): { dismiss: () => void } {
  // Warm honey-amber + rotate-left icon
  return buildActionableToast(
    message,
    "fa-rotate-left",
    "#fff1c9",
    "#c96f0e",
    "Undo",
    onUndo,
    duration,
  );
}

/**
 * Shows a toast with a clickable action button. Generic version of
 * showUndoToast — use for any toast that needs a user-triggered action
 * (e.g. "Reload" after a cross-tab edit). Same anti-XSS guarantee:
 * label is set via textContent, never innerHTML.
 */
export function showActionToast(
  message: string,
  actionLabel: string,
  onAction: () => void,
  duration: number = 8000,
): { dismiss: () => void } {
  // Soft sky-cream info surface
  return buildActionableToast(
    message,
    "fa-info-circle",
    "#e0efff",
    "#2b6de0",
    actionLabel,
    onAction,
    duration,
  );
}

/**
 * Shared builder for toasts with a clickable button (Undo/Action variants).
 * Clicking the button runs `onClick`, cancels the auto-dismiss, and removes
 * the toast immediately. Returns a handle to dismiss it programmatically.
 */
function buildActionableToast(
  message: string,
  icon: string,
  bg: string,
  iconColor: string,
  buttonLabel: string,
  onClick: () => void,
  duration: number,
): { dismiss: () => void } {
  if (typeof window === "undefined") return { dismiss: () => {} };

  const toast = buildToastShell(message, icon, bg, iconColor, "info");

  let timer: ReturnType<typeof setTimeout> | 0 = 0;
  const close = () => {
    if (timer) clearTimeout(timer);
    timer = 0;
    dismissToast(toast);
  };

  // Real <button> element + addEventListener (no innerHTML) — keeps the
  // anti-XSS guarantee: label is set via textContent, never innerHTML.
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = buttonLabel;
  btn.style.cssText =
    `margin-left:auto;flex-shrink:0;cursor:pointer;border:1.5px solid #1e1714;` +
    `background:#fffef7;color:#1e1714;font-weight:700;` +
    `font-size:0.8rem;padding:0.25rem 0.7rem;border-radius:8px;` +
    `box-shadow:2px 2px 0 #1e1714;`;
  btn.addEventListener("click", () => {
    try {
      onClick();
    } catch (err) {
      console.error("Toast action failed:", err);
    }
    close();
  });

  toast.appendChild(btn);
  document.body.appendChild(toast);

  timer = setTimeout(() => {
    timer = 0;
    dismissToast(toast);
  }, duration);

  return { dismiss: close };
}

/** Build the shared toast div (pill, icon, message). No timers attached. */
function buildToastShell(
  message: string,
  icon: string,
  bg: string,
  iconColor: string,
  type: ToastType,
): HTMLElement {
  const toast = document.createElement("div");
  toast.className = "toast-pop";
  toast.setAttribute("role", type === "error" ? "alert" : "status");
  toast.setAttribute("aria-live", type === "error" ? "assertive" : "polite");
  toast.style.cssText =
    `position:fixed;right:1rem;bottom:4.25rem;z-index:45;max-width:min(360px,calc(100vw - 2rem));` +
    `display:flex;align-items:center;gap:0.55rem;padding:0.65rem 0.95rem;border-radius:12px;` +
    `background:${bg};color:#1e1714;border:1.5px solid #1e1714;font-weight:600;font-size:0.875rem;` +
    `line-height:1.4;box-shadow:2.5px 2.5px 0 #1e1714;`;

  // Icon (decorative) — safe static markup.
  const iconEl = document.createElement("i");
  iconEl.className = `fas ${icon}`;
  iconEl.style.cssText = `color:${iconColor};flex-shrink:0;font-size:1rem;`;
  iconEl.setAttribute("aria-hidden", "true");

  // Message via textContent — NEVER innerHTML. Remote-controlled strings (live
  // collab display names) would otherwise be a stored-XSS vector.
  const msgEl = document.createElement("span");
  msgEl.textContent = message;

  toast.append(iconEl, msgEl);
  return toast;
}

/** Slide-out + remove a toast element (idempotent). */
function dismissToast(toast: HTMLElement): void {
  if (!toast.isConnected) return;
  toast.classList.add("animate-slide-out-right");
  setTimeout(() => toast.remove(), 300);
}

/**
 * Copies text to clipboard with toast feedback
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text?.trim()) {
    console.warn("No content to copy to clipboard");
    return false;
  }

  try {
    await navigator.clipboard.writeText(text);
    showToast("Copied to clipboard!", "success");
    return true;
  } catch (err) {
    console.error("Error copying to clipboard:", err);
    showToast("Failed to copy to clipboard", "error");
    return false;
  }
}

/**
 * Format a date with standard options
 */
export function formatDate(
  date: string | Date,
  options: Intl.DateTimeFormatOptions = {},
): string {
  const defaultOptions: Intl.DateTimeFormatOptions = {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  };

  const dateObj = date instanceof Date ? date : new Date(date);

  try {
    return dateObj.toLocaleString("en-US", { ...defaultOptions, ...options });
  } catch (err) {
    console.error("Error formatting date:", err);
    return "Unknown date";
  }
}

/**
 * The one place a caught error becomes a toast.
 *
 * Two rules the four call sites kept getting wrong by hand:
 *
 * 1. NO "Error:" PREFIX. The server's messages are already finished warm
 *    sentences ("Today's recording allowance is used up — it refills
 *    tomorrow."). Stapling "Error:" on the front turned the house voice into
 *    a stack trace.
 * 2. A LIMIT IS NOT A FAILURE. Hitting an allowance is an expected, benign
 *    event, so it gets the amber "heads up" treatment, never the red one.
 *    (Design law: limits are met as a warm sentence, never a number.)
 */
export function showErrorToast(
  error: unknown,
  fallback: string,
): HTMLElement | null {
  const message = error instanceof Error && error.message.trim()
    ? error.message.trim()
    : fallback;
  // Deliberately NOT matching a bare "reset": "Connection reset by peer" is
  // an ordinary network failure, and painting it amber would tell someone
  // their upload was fine when it wasn't. Match the guard's actual phrasings.
  const isLimit =
    /allowance|too many|slow down|busy today|refills|things reset|back tomorrow|it refills/i
      .test(message);
  return showToast(
    message,
    isLimit ? "warning" : "error",
    isLimit ? 6000 : 4000,
  );
}
