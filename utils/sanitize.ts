/**
 * HTML Sanitization Utilities
 *
 * Safe alternatives to dangerouslySetInnerHTML
 * Prevents XSS attacks from untrusted content
 */

import { Marked } from "marked";
import { speakerColor, speakerTextColor } from "@core/theme/speakerColors.ts";

/**
 * Escape HTML entities to prevent XSS
 */
export function escapeHtml(text: string): string {
  const htmlEscapes: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };

  return text.replace(/[&<>"']/g, (char) => htmlEscapes[char]);
}

/**
 * Sanitize and format transcript with speaker highlighting.
 * Returns safe HTML string with only allowed tags.
 *
 * When the conversation's speaker list is provided, each KNOWN speaker's name
 * is tinted with their stable palette color (the same color that identifies
 * them in Voices bars and action-item dots). The injected color is always one
 * of our own palette constants, and the text is escaped before any HTML is
 * added — both XSS-safe by construction.
 */
export function formatTranscriptSafe(
  text: string,
  speakers: readonly string[] = [],
): string {
  if (!text) return "";

  const escaped = escapeHtml(text);
  const lines = escaped.split("\n");

  const knownSpeakersPattern = speakers
    .map((s) => escapeHtml(s.trim()))
    .filter((s) => s)
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");

  const knownRegex = knownSpeakersPattern
    ? new RegExp(`^(${knownSpeakersPattern}):\\s*(.*)`)
    : null;
  // Single backslashes: this is a regex LITERAL, not a string. `\\s` here would
  // mean a literal backslash followed by "s", which matches no real transcript.
  const fallbackRegex = /^(Speaker\s*\d+|[A-Z][a-z]+):\s*(.*)/;

  let currentSpeaker = "";
  let currentColor = "var(--accent-ink)";
  let html = "";
  let isFirstUtterance = true;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    let newSpeaker = null;
    let restOfLine = line;

    if (knownRegex && knownRegex.test(line)) {
      const match = line.match(knownRegex);
      if (match) {
        newSpeaker = match[1];
        restOfLine = match[2];
      }
    } else if (fallbackRegex.test(line)) {
      const match = line.match(fallbackRegex);
      if (match) {
        newSpeaker = match[1];
        restOfLine = match[2];
      }
    }

    if (newSpeaker) {
      if (!isFirstUtterance) {
        html += `</div></div>`;
      }
      isFirstUtterance = false;
      currentSpeaker = newSpeaker;
      const isKnownSpeaker = speakers.includes(currentSpeaker);
      currentColor = isKnownSpeaker
        ? speakerColor(currentSpeaker, speakers)
        : "var(--accent-ink)";
      const resolvedSpeakerText = isKnownSpeaker
        ? speakerTextColor(currentSpeaker, speakers)
        : "var(--accent-ink)";

      html +=
        `<div class="transcript-utterance" style="margin-bottom: 1.25rem; border-left: 3px solid ${currentColor}; padding-left: 0.85rem;">`;
      html +=
        `<div class="transcript-speaker" data-speaker="${currentSpeaker}" data-line-index="${lineIdx}" title="Click to rename, merge, or reassign this line" style="font-weight: 700; font-size: 0.8rem; letter-spacing: 0.02em; color: ${resolvedSpeakerText}; margin-bottom: 0.2rem; cursor: pointer;">${currentSpeaker}</div>`;
      html +=
        `<div class="transcript-text" style="color: var(--color-text); line-height: 1.6;">`;
      if (restOfLine.trim()) {
        html += `${restOfLine}<br/>`;
      }
    } else {
      if (isFirstUtterance) {
        html +=
          `<div class="transcript-utterance" style="margin-bottom: 1.25rem; padding-left: 0.85rem;">`;
        html +=
          `<div class="transcript-text" style="color: var(--color-text); line-height: 1.6;">`;
        isFirstUtterance = false;
      }
      html += `${line}<br/>`;
    }
  }

  if (!isFirstUtterance) {
    html += `</div></div>`;
  }

  return html;
}

// Only these URL schemes are allowed in rendered links/images. Anything else
// (javascript:, data:, vbscript:, ...) is a known XSS vector and gets dropped.
const SAFE_URL_SCHEME = /^(https?:|mailto:|tel:|#|\/|\.)/i;

function safeHref(href: string | null | undefined): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  // Strip control chars + whitespace that can hide a `java\tscript:` scheme
  // before the scheme check. Test the cleaned copy, return the trimmed original.
  // deno-lint-ignore no-control-regex
  const cleaned = trimmed.replace(/[\u0000-\u0020]/g, "");
  return SAFE_URL_SCHEME.test(cleaned) ? trimmed : null;
}

// A dedicated Marked instance for rendering AI-generated summaries and exports.
// GFM gives us tables, strikethrough, and autolinks; `breaks` keeps single
// newlines as line breaks (conversational summaries lean on them).
//
// Two XSS guards, no DOM sanitizer (and no jsdom weight) — runs identically in
// SSR and on the client:
//   1. Raw HTML in the source is escaped (the `html` token override), so a
//      literal <script>/<img onerror> comes out inert text.
//   2. Link/image URLs are scheme-checked (`safeHref`), so a markdown link like
//      [x](javascript:alert(1)) — which marked would otherwise render as a live
//      href — is stripped to plain text / a dead link.
// The markdown the AI *intends* (headers, lists, bold, code, tables, safe
// links) still renders, because that arrives as structured tokens.
const markedInstance = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html(token: { text: string }): string {
      return escapeHtml(token.text);
    },
    link({ href, title, tokens }): string {
      const safe = safeHref(href);
      const text = this.parser.parseInline(tokens);
      if (!safe) return text; // drop the link, keep the visible text
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      return `<a href="${
        escapeHtml(safe)
      }"${titleAttr} rel="noopener noreferrer nofollow" target="_blank">${text}</a>`;
    },
    image({ href, title, text }): string {
      const safe = safeHref(href);
      if (!safe) return escapeHtml(text); // drop the image, keep alt text
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      return `<img src="${escapeHtml(safe)}" alt="${
        escapeHtml(text)
      }"${titleAttr} />`;
    },
  },
});

/**
 * Render markdown-style text (AI summaries, exports) to safe HTML.
 *
 * Uses Marked for real markdown parsing — headers, bold/italic, ordered and
 * unordered lists, code blocks, blockquotes, links, and GFM tables — while
 * escaping any raw HTML embedded in the source so the output stays XSS-safe.
 * Output is a string for dangerouslySetInnerHTML.
 */
export function formatMarkdownSafe(text: string): string {
  if (!text) return "";

  const html = markedInstance.parse(text, { async: false }) as string;

  // No inline line-height: it out-ranked every stylesheet rule and froze
  // markdown leading at 1.7 app-wide. .markdown-body CSS owns it now, so
  // contexts (summary card vs Ask) can size their own prose.
  return `<div class="markdown-body">${html}</div>`;
}
