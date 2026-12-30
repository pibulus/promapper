/**
 * Browser A4 print-window PDF builder for Export Studio.
 *
 * Pure HTML builder (`buildExportPrintHtml`) + popup print launcher
 * (`openExportPrintPdf`), using `formatMarkdownSafe` + `escapeHtml` from
 * `@utils/sanitize.ts` so user/LLM markdown never injects unescaped markup.
 */

import { escapeHtml, formatMarkdownSafe } from "@utils/sanitize.ts";

const INK = "#1e1714";
const RULE = "#d8cbbb";

export interface ExportPrintPdfOptions {
  markdown: string;
  docTitle: string;
  promptLabel: string;
  dateLabel?: string;
}

export function buildExportPrintHtml({
  markdown,
  docTitle,
  promptLabel,
  dateLabel = new Date().toLocaleDateString(),
}: ExportPrintPdfOptions): string {
  const htmlContent = formatMarkdownSafe(markdown);
  const safeTitle = escapeHtml(docTitle);
  const safeLabel = escapeHtml(promptLabel);
  const safeDate = escapeHtml(dateLabel);

  return `<!DOCTYPE html>
<html>
  <head>
    <title>${safeTitle}</title>
    <style>
      @media print {
        @page {
          margin: 18mm;
          size: A4;
        }
      }
      body {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        line-height: 1.6;
        color: #2a221e;
        max-width: 8.5in;
        margin: 0 auto;
        padding: 1rem;
      }
      h1, h2, h3, h4 {
        color: ${INK};
        margin-top: 1.5em;
      }
      h1 { font-size: 22pt; border-bottom: 1px solid ${RULE}; padding-bottom: 0.35em; }
      h2 { font-size: 16pt; margin-bottom: 0.45em; }
      h3 { font-size: 13pt; }
      h4 { font-size: 11.5pt; }
      p {
        margin: 0.75em 0;
      }
      blockquote {
        margin: 1em 0;
        padding: 0.4em 1em;
        border-left: 3px solid ${RULE};
        color: #57493f;
        font-style: italic;
      }
      table {
        border-collapse: collapse;
        margin: 1em 0;
        width: 100%;
        font-size: 10.5pt;
      }
      th, td {
        border: 1px solid #e2d8cc;
        padding: 0.4em 0.7em;
        text-align: left;
        vertical-align: top;
      }
      th { background: #faf3ea; }
      tr { break-inside: avoid; }
      code, pre {
        background: #faf3ea;
        padding: 2px 6px;
        border-radius: 4px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      pre {
        padding: 1em;
        overflow-x: auto;
      }
      ul, ol {
        margin: 0.5em 0;
        padding-left: 1.8em;
      }
      ul.task-list {
        list-style: none;
        padding-left: 0.4em;
      }
      li {
        margin: 0.35em 0;
      }
      a {
        color: ${INK};
        text-decoration: underline;
      }
      del {
        color: #6b5d53;
      }
      input[type="checkbox"] {
        margin-right: 0.45em;
        accent-color: ${INK};
      }
      .header {
        margin-bottom: 1.8em;
        padding-bottom: 0.85em;
        border-bottom: 2px solid ${INK};
      }
      .header h1 {
        border-bottom: none;
        margin: 0;
        padding: 0;
      }
      .footer {
        margin-top: 3em;
        padding-top: 1em;
        border-top: 1px solid ${RULE};
        font-size: 9pt;
        color: #6b5d53;
        text-align: center;
      }
    </style>
  </head>
  <body>
    <div class="header">
      <h1>${safeTitle}</h1>
      <p style="color: #6b5d53; font-size: 10.5pt; margin: 0.35em 0 0;">${safeLabel} &middot; ${safeDate}</p>
    </div>
    <div>${htmlContent}</div>
    <div class="footer">
      Mapped with ProMapper &middot; promapper.app
    </div>
  </body>
</html>`;
}

export type PrintPdfResult = "opened" | "popup_blocked" | "error";

export function openExportPrintPdf(
  options: ExportPrintPdfOptions,
  onPrintTriggered?: () => void,
): PrintPdfResult {
  if (typeof window === "undefined") return "error";
  try {
    const printWindow = window.open("", "_blank");
    if (!printWindow) return "popup_blocked";

    printWindow.document.write(buildExportPrintHtml(options));
    printWindow.document.close();

    setTimeout(() => {
      printWindow.print();
      onPrintTriggered?.();
    }, 250);
    return "opened";
  } catch {
    return "error";
  }
}
