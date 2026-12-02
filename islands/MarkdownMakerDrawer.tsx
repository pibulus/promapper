/**
 * MarkdownMaker Drawer Island — Export Studio
 *
 * Right-hand slide-in studio for turning mapped conversations into crisp
 * documents, action plans, summaries, Slide-o-Matic presentation decks, or
 * instant zero-latency board Markdown — with formatted preview, visual slide
 * cards, inline Markdown/JSON editing, PDF/file download, and local snapshots.
 */

import { useComputed, useSignal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  buildExportPrompt,
  DECK_PROMPT_ID,
  isDeckWorthy,
  markdownPrompts,
  parseFormatMismatch,
  pickExportFormats,
} from "../utils/markdownPrompts.ts";
import { buildDeckUrl, parseDeckJson } from "../utils/deckExport.ts";
import { buildInstantBoardMarkdown } from "../core/export/exportContext.ts";
import {
  soundBloom,
  soundHover,
  soundTick,
  soundToggle,
} from "@utils/sound.ts";
import { conversationData } from "@signals/conversationStore.ts";
import { markdownService } from "../utils/markdownService.ts";
import { formatMarkdownSafe } from "../utils/sanitize.ts";
import { showToast, showUndoToast } from "../utils/toast.ts";
import { resampleIntoFreshMap } from "@utils/resample.ts";
import { isSpanish } from "../utils/i18n.ts";
import ChonkyQrCard from "../components/ChonkyQrCard.tsx";
import {
  deriveSnapshotTitle,
  type ExportSnapshot,
  getAllSnapshots,
  getSnapshotsFor,
  writeSnapshots,
} from "../core/storage/exportSnapshots.ts";

interface MarkdownMakerDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  transcript: string;
  conversationId: string;
}

const MIN_VISIBLE_MS = 450;
const INSTANT_BOARD_ID = "instant-board";

type SavedOutput = ExportSnapshot;

export default function MarkdownMakerDrawer(
  { isOpen, onClose, transcript, conversationId }: MarkdownMakerDrawerProps,
) {
  const selectedPromptId = useSignal<string | null>(null);
  const customPrompt = useSignal("");
  const customOpen = useSignal(false);
  const showMoreFormats = useSignal(false);
  const markdown = useSignal("");
  const previewMode = useSignal<"rendered" | "raw">("rendered");
  const justCopied = useSignal(false);
  const loading = useSignal(false);
  const error = useSignal<string | null>(null);
  const formatHint = useSignal<string | null>(null);
  const deckUrl = useSignal<string | null>(null);
  const savedOutputs = useSignal<SavedOutput[]>([]);
  const activeDraftId = useSignal<string | null>(null);

  const drawerRef = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const [shouldRender, setShouldRender] = useState(false);
  const [isAnimating, setIsAnimating] = useState(false);

  const spanish = isSpanish();

  const recommendedPrompts = useComputed(() => {
    const data = conversationData.value;
    return pickExportFormats({
      actionItemCount: data?.actionItems?.length ?? 0,
      completedActionCount: data?.actionItems?.filter((a) =>
        a.status === "completed"
      ).length ?? 0,
      topicCount: data?.nodes?.length ?? 0,
      transcriptLength: transcript.length,
      speakerCount: data?.transcript?.speakers?.length ?? 0,
    });
  });

  const deckWorthy = useComputed(() => {
    const data = conversationData.value;
    const noteText = data?.notes?.trim() ?? "";
    return isDeckWorthy({
      actionItemCount: data?.actionItems?.length ?? 0,
      completedActionCount: data?.actionItems?.filter((a) =>
        a.status === "completed"
      ).length ?? 0,
      topicCount: data?.nodes?.length ?? 0,
      transcriptLength: transcript.trim().length,
      speakerCount: data?.transcript?.speakers?.length ?? 0,
      summaryLength: data?.summary?.trim().length ?? 0,
      noteLength: noteText.length,
    });
  });

  const showDeckBanner = useComputed(() =>
    deckWorthy.value ||
    selectedPromptId.value === DECK_PROMPT_ID ||
    Boolean(deckUrl.value)
  );

  const extraPrompts = useComputed(() => {
    const topIds = new Set(recommendedPrompts.value.map((p) => p.id));
    return markdownPrompts.filter(
      (p) =>
        (p.id !== DECK_PROMPT_ID || !showDeckBanner.value) &&
        !topIds.has(p.id),
    );
  });

  const parsedDeckSlides = useComputed(() => {
    if (!markdown.value.trim()) return null;
    if (selectedPromptId.value !== DECK_PROMPT_ID) return null;
    return parseDeckJson(markdown.value);
  });

  const isDeckView = useComputed(() =>
    selectedPromptId.value === DECK_PROMPT_ID &&
    parsedDeckSlides.value !== null
  );

  const runningLabel = useComputed(() => {
    const id = selectedPromptId.value;
    if (!id) return spanish ? "exportación personalizada" : "custom export";
    if (id === DECK_PROMPT_ID) {
      return spanish ? "deck de Slide-o-Matic" : "Slide-o-Matic deck";
    }
    return markdownPrompts.find((p) => p.id === id)?.label ?? "export";
  });

  useEffect(() => {
    if (isOpen) return;
    loading.value = false;
    error.value = null;
    formatHint.value = null;
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && conversationId) {
      loadSavedOutputs();
    }
  }, [isOpen, conversationId]);

  useEffect(() => {
    if (isOpen) {
      setShouldRender(true);
      setTimeout(() => setIsAnimating(true), 50);
    } else {
      setIsAnimating(false);
      const timeout = setTimeout(() => setShouldRender(false), 450);
      return () => clearTimeout(timeout);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    lastFocused.current = document.activeElement as HTMLElement | null;
    const focusTimer = setTimeout(() => drawerRef.current?.focus(), 80);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      lastFocused.current?.focus?.();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [isOpen, onClose]);

  async function refreshDeckUrlFromContent(rawContent: string) {
    const slides = parseDeckJson(rawContent);
    if (!slides) {
      deckUrl.value = null;
      return null;
    }
    const projectTitle = conversationData.value?.conversation?.title;
    const url = await buildDeckUrl(slides, projectTitle);
    deckUrl.value = url;
    return slides;
  }

  function loadSavedOutputs() {
    savedOutputs.value = getSnapshotsFor(conversationId);
  }

  function currentFormatLabel(): string {
    if (selectedPromptId.value === INSTANT_BOARD_ID) return "Board";
    if (selectedPromptId.value) {
      return (
        markdownPrompts.find((p) => p.id === selectedPromptId.value)?.label ||
        "Custom"
      );
    }
    return "Custom";
  }

  function saveOutput() {
    if (!markdown.value || !conversationId) return;

    const label = currentFormatLabel();
    const allOutputs = getAllSnapshots();
    const existingIndex = activeDraftId.value
      ? allOutputs.findIndex((o) => o.id === activeDraftId.value)
      : -1;

    const title = deriveSnapshotTitle(
      markdown.value,
      label,
      conversationData.value?.conversation?.title,
    );

    let newId: string | null = null;
    if (existingIndex >= 0) {
      allOutputs[existingIndex] = {
        ...allOutputs[existingIndex],
        content: markdown.value,
        prompt: label,
        title,
      };
    } else {
      newId = crypto.randomUUID();
      allOutputs.push({
        id: newId,
        conversation_id: conversationId,
        content: markdown.value,
        prompt: label,
        title,
        created_at: new Date().toISOString(),
      });
    }

    if (!writeSnapshots(allOutputs)) {
      showToast(
        "Couldn't save snapshot — browser storage is full. Copy or download instead.",
        "error",
        6000,
      );
      return;
    }
    if (newId) activeDraftId.value = newId;
    loadSavedOutputs();
    showToast(
      existingIndex >= 0 ? "Snapshot updated" : "Snapshot saved",
      "success",
    );
  }

  async function loadDraft(
    output: SavedOutput,
    mode: "rendered" | "raw" = "rendered",
  ) {
    error.value = null;
    formatHint.value = null;
    markdown.value = output.content;
    activeDraftId.value = output.id;

    const isSavedDeck = output.prompt === "Deck" ||
      parseDeckJson(output.content) !== null;
    if (isSavedDeck) {
      selectedPromptId.value = DECK_PROMPT_ID;
      await refreshDeckUrlFromContent(output.content);
    } else {
      deckUrl.value = null;
      const matched = markdownPrompts.find((p) => p.label === output.prompt);
      selectedPromptId.value = matched?.id ??
        (output.prompt === "Board" ? INSTANT_BOARD_ID : null);
    }

    previewMode.value = mode;
    showToast(
      mode === "raw"
        ? (isSavedDeck ? "Loaded deck JSON" : "Loaded in Markdown editor")
        : "Snapshot loaded into preview",
      "info",
    );
  }

  function deleteOutput(id: string) {
    const allOutputs = getAllSnapshots();
    const removed = allOutputs.find((o) => o.id === id);
    if (!removed) return;

    if (!writeSnapshots(allOutputs.filter((o) => o.id !== id))) {
      showToast("Couldn't delete snapshot — try again", "error");
      return;
    }
    if (activeDraftId.value === id) activeDraftId.value = null;
    loadSavedOutputs();

    showUndoToast("Snapshot removed", () => {
      if (!writeSnapshots([...getAllSnapshots(), removed])) {
        showToast(
          "Couldn't restore snapshot — browser storage is full.",
          "error",
          6000,
        );
        return;
      }
      loadSavedOutputs();
    });
  }

  function generateInstantBoard() {
    const instant = buildInstantBoardMarkdown(
      conversationData.value,
      transcript,
    );
    if (!instant.trim()) {
      showToast("Nothing on the board to export yet", "warning");
      return;
    }
    error.value = null;
    formatHint.value = null;
    deckUrl.value = null;
    selectedPromptId.value = INSTANT_BOARD_ID;
    activeDraftId.value = null;
    markdown.value = instant;
    previewMode.value = "rendered";
    soundBloom();
    showToast(
      spanish
        ? "Markdown instantáneo del tablero listo"
        : "Instant board Markdown ready",
      "success",
    );
  }

  async function generateFromPreset(promptId: string) {
    const promptOption = markdownPrompts.find((p) => p.id === promptId);
    const hasBoardContent = Boolean(
      transcript.trim() ||
        conversationData.value?.summary?.trim() ||
        (conversationData.value?.actionItems?.length ?? 0) > 0,
    );
    if (!promptOption || !hasBoardContent) {
      error.value = "No map or transcript content available yet.";
      showToast("No content available to export yet", "error");
      return;
    }
    const sourceText = transcript.trim() ||
      conversationData.value?.summary?.trim() ||
      conversationData.value?.conversation?.title || "Project map";
    await runExport(
      () =>
        markdownService.generateMarkdown(
          buildExportPrompt(promptOption),
          sourceText,
          conversationData.value ?? undefined,
        ),
      promptId,
    );
  }

  async function generateFromCustom() {
    const hasBoardContent = Boolean(
      transcript.trim() ||
        conversationData.value?.summary?.trim() ||
        (conversationData.value?.actionItems?.length ?? 0) > 0,
    );
    if (!customPrompt.value.trim() || !hasBoardContent) {
      error.value = "Describe a format first so we know what to build.";
      showToast("Describe a format first", "warning");
      return;
    }
    const sourceText = transcript.trim() ||
      conversationData.value?.summary?.trim() || "Project map";
    await runExport(
      () =>
        markdownService.generateMarkdown(
          customPrompt.value,
          sourceText,
          conversationData.value ?? undefined,
        ),
      null,
    );
  }

  async function runExport(
    work: () => Promise<string>,
    promptId: string | null,
  ) {
    loading.value = true;
    error.value = null;
    formatHint.value = null;
    deckUrl.value = null;
    selectedPromptId.value = promptId;

    const start = Date.now();
    try {
      const result = await work();

      const elapsed = Date.now() - start;
      if (elapsed < MIN_VISIBLE_MS) {
        await new Promise((r) => setTimeout(r, MIN_VISIBLE_MS - elapsed));
      }

      const mismatch = parseFormatMismatch(result);
      if (mismatch) {
        formatHint.value = mismatch;
        showToast("Suggested a better-fitting format", "info");
        return;
      }
      if (!result.trim()) {
        error.value = "The export came back empty — give it another go.";
        showToast("The export came back empty — try again", "error");
        return;
      }

      if (promptId === DECK_PROMPT_ID) {
        const slides = parseDeckJson(result);
        if (!slides) {
          error.value =
            "The slide deck didn't come out cleanly — give it another go.";
          showToast(
            "The slide deck didn't come out cleanly — try again",
            "error",
          );
          return;
        }
        const projectTitle = conversationData.value?.conversation?.title;
        const url = await buildDeckUrl(slides, projectTitle);
        markdown.value = JSON.stringify(slides, null, 2);
        previewMode.value = "rendered";
        activeDraftId.value = null;
        deckUrl.value = url;
        showToast(
          spanish
            ? `Deck listo (${slides.length} diapositivas) — ábrelo en Slide-o-Matic`
            : `Deck ready (${slides.length} slides) — open in Slide-o-Matic`,
          "success",
        );
      } else {
        markdown.value = result;
        previewMode.value = "rendered";
        activeDraftId.value = null;
        showToast("Export ready", "success");
      }

      soundBloom();
    } catch (err) {
      error.value = err instanceof Error ? err.message : "Generation failed";
      showToast(
        err instanceof Error ? err.message : "Failed to generate export",
        "error",
      );
    } finally {
      loading.value = false;
    }
  }

  async function copyToClipboard() {
    try {
      await navigator.clipboard.writeText(markdown.value);
      justCopied.value = true;
      setTimeout(() => {
        justCopied.value = false;
      }, 1600);
      showToast("Copied to clipboard", "success");
    } catch (_err) {
      showToast("Failed to copy", "error");
    }
  }

  async function copySavedOutput(content: string) {
    try {
      await navigator.clipboard.writeText(content);
      showToast("Copied to clipboard", "success");
    } catch (_err) {
      showToast("Failed to copy", "error");
    }
  }

  function resampleText(text: string) {
    if (!text.trim()) return;
    onClose();
    void resampleIntoFreshMap(text, {
      start: "Resampling into a fresh map…",
      failed: "Couldn't resample that export — try again.",
    });
  }

  function downloadExportFile() {
    if (!markdown.value) return;

    try {
      const asJson = selectedPromptId.value === DECK_PROMPT_ID;
      const blob = new Blob([markdown.value], {
        type: asJson ? "application/json" : "text/markdown",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;

      const promptLabel = currentFormatLabel();
      const titleSlug = (conversationData.value?.conversation?.title ?? "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40);
      const timestamp = new Date().toISOString().split("T")[0];
      const ext = asJson ? "json" : "md";
      a.download = `${
        titleSlug ? titleSlug + "-" : ""
      }${promptLabel}-${timestamp}.${ext}`;

      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      showToast(`Downloaded .${ext} file`, "success");
    } catch (_err) {
      showToast("Failed to download", "error");
    }
  }

  function downloadPDF() {
    if (!markdown.value || selectedPromptId.value === DECK_PROMPT_ID) return;

    try {
      const printWindow = window.open("", "_blank");
      if (!printWindow) {
        showToast("Allow popups to export PDF", "warning");
        return;
      }

      const promptLabel = currentFormatLabel();

      const escapeHtml = (s: string) =>
        s
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#39;");

      const inline = (s: string) =>
        s
          .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
          .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
          .replace(/`([^`]+)`/g, "<code>$1</code>");

      const renderPrintHtml = (md: string): string => {
        const out: string[] = [];
        let para: string[] = [];
        let code: string[] = [];
        let list: "ul" | "ol" | null = null;
        let inCode = false;
        let table: string[][] = [];
        let sawTableSep = false;
        let quote: string[] = [];
        const closeList = () => {
          if (list) out.push(`</${list}>`);
          list = null;
        };
        const flushPara = () => {
          if (para.length) out.push(`<p>${inline(para.join("<br>"))}</p>`);
          para = [];
        };
        const flushQuote = () => {
          if (quote.length) {
            out.push(`<blockquote>${inline(quote.join("<br>"))}</blockquote>`);
          }
          quote = [];
        };
        const flushTable = () => {
          if (table.length) {
            const width = Math.max(...table.map((r) => r.length));
            const pad = (
              r: string[],
            ) => [...r, ...Array(Math.max(0, width - r.length)).fill("")];
            const cells = (r: string[], tag: string) =>
              pad(r).map((c) => `<${tag}>${inline(c)}</${tag}>`).join("");
            const head = sawTableSep && table.length > 1 ? table[0] : null;
            const rows = head ? table.slice(1) : table;
            out.push(
              `<table>` +
                (head ? `<thead><tr>${cells(head, "th")}</tr></thead>` : "") +
                `<tbody>` +
                rows.map((r) => `<tr>${cells(r, "td")}</tr>`).join("") +
                `</tbody></table>`,
            );
          }
          table = [];
          sawTableSep = false;
        };
        for (const line of escapeHtml(md).split("\n")) {
          if (/^\s*\|.*\|\s*$/.test(line) && !inCode) {
            flushPara();
            flushQuote();
            closeList();
            if (/^\s*\|[\s\-:|]+\|\s*$/.test(line)) {
              sawTableSep = true;
            } else {
              table.push(
                line.trim().replace(/^\||\|$/g, "").split("|").map((c) =>
                  c.trim()
                ),
              );
            }
            continue;
          }
          flushTable();
          const quoted = line.match(/^\s*&gt;\s?(.*)$/);
          if (quoted && !inCode) {
            flushPara();
            closeList();
            quote.push(quoted[1]);
            continue;
          }
          flushQuote();
          if (line.trim().startsWith("```")) {
            flushPara();
            closeList();
            if (inCode) {
              out.push(`<pre>${code.join("\n")}</pre>`);
              code = [];
            }
            inCode = !inCode;
            continue;
          }
          if (inCode) {
            code.push(line);
            continue;
          }
          const heading = line.match(/^(#{1,4})\s+(.*)$/);
          if (heading) {
            flushPara();
            closeList();
            const level = heading[1].length;
            out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
            continue;
          }
          const checkbox = line.match(/^\s*[-*•]\s+\[([ xX])\]\s+(.*)$/);
          if (checkbox) {
            flushPara();
            if (list !== "ul") {
              closeList();
              out.push(`<ul class="task-list">`);
              list = "ul";
            }
            const checked = checkbox[1].toLowerCase() === "x";
            out.push(
              `<li class="task-item${
                checked ? " is-done" : ""
              }"><span class="task-box">${checked ? "☑" : "☐"}</span> ${
                inline(checkbox[2])
              }</li>`,
            );
            continue;
          }
          const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
          const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
          if (bullet || numbered) {
            flushPara();
            const want = bullet ? "ul" : "ol";
            if (list !== want) {
              closeList();
              out.push(`<${want}>`);
              list = want;
            }
            out.push(`<li>${inline((bullet ?? numbered)![1])}</li>`);
            continue;
          }
          if (!line.trim()) {
            flushPara();
            closeList();
            continue;
          }
          para.push(line);
        }
        if (inCode && code.length) out.push(`<pre>${code.join("\n")}</pre>`);
        flushPara();
        flushQuote();
        flushTable();
        closeList();
        return out.join("\n");
      };
      const htmlContent = renderPrintHtml(markdown.value);

      const INK = "#1e1714";
      const RULE = "#d8cbbb";
      const docTitle = conversationData.value?.conversation?.title?.trim() ||
        promptLabel;

      printWindow.document.write(`
        <!DOCTYPE html>
        <html>
          <head>
            <title>${escapeHtml(docTitle)}</title>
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
              li.task-item {
                display: flex;
                align-items: baseline;
                gap: 0.5em;
              }
              li.task-item.is-done {
                color: #6b5d53;
              }
              .task-box {
                font-size: 1.08em;
                font-weight: 700;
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
              <h1>${escapeHtml(docTitle)}</h1>
              <p style="color: #6b5d53; font-size: 10.5pt; margin: 0.35em 0 0;">${
        escapeHtml(promptLabel)
      } &middot; ${new Date().toLocaleDateString()}</p>
            </div>
            <div>${htmlContent}</div>
            <div class="footer">
              Mapped with ProMapper &middot; promapper.app
            </div>
          </body>
        </html>
      `);

      printWindow.document.close();

      setTimeout(() => {
        printWindow.print();
        showToast("Opening print dialog for PDF…", "success");
      }, 250);
    } catch (_err) {
      showToast("Failed to generate PDF", "error");
    }
  }

  if (!shouldRender) return null;

  const renderedPreviewHtml =
    markdown.value && previewMode.value === "rendered" &&
      !isDeckView.value
      ? formatMarkdownSafe(markdown.value)
      : "";

  const visibleGridPrompts = showMoreFormats.value
    ? [...recommendedPrompts.value, ...extraPrompts.value]
    : recommendedPrompts.value;

  return (
    <>
      {/* Fading backdrop scrim */}
      <div
        onClick={onClose}
        aria-hidden="true"
        class={`export-drawer-backdrop ${isAnimating ? "is-visible" : ""}`}
      />

      {/* Export Studio Drawer */}
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label={spanish ? "Exportar conversación" : "Export conversation"}
        tabIndex={-1}
        class={`markdown-maker-drawer export-drawer ${
          isAnimating ? "is-open" : ""
        }`}
      >
        {/* Header — unified Soft Neo Toybrut card-header grammar */}
        <div class="dashboard-card-header export-drawer-header">
          <div class="card-header-title">
            <span class="card-header-icon" aria-hidden="true">
              <i class="fa fa-file-export"></i>
            </span>
            <h2 class="card-header-heading">
              {spanish ? "Estudio de Exportación" : "Export Studio"}
            </h2>
            {savedOutputs.value.length > 0 && (
              <span class="card-header-count">
                {savedOutputs.value.length} {spanish ? "guardados" : "saved"}
              </span>
            )}
          </div>
          <div class="card-header-actions">
            <button
              type="button"
              onClick={onClose}
              class="card-icon-btn tooltip-btn"
              data-tip={spanish ? "Cerrar" : "Close"}
              data-tip-align="right"
              aria-label="Close export drawer"
            >
              <i class="fa fa-xmark" aria-hidden="true"></i>
            </button>
          </div>
        </div>

        {/* Content */}
        <div class="flex-1 overflow-y-auto overflow-x-hidden p-4 space-y-3.5">
          {/* Format Picker Header + Instant Board + Custom */}
          <div class="space-y-2.5">
            <div class="export-studio-lead">
              <span>
                {spanish ? "Documentos y planes" : "Documents & plans"}
              </span>
              <div class="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  class={`export-custom-pill ${
                    selectedPromptId.value === INSTANT_BOARD_ID ? "is-open" : ""
                  }`}
                  title={spanish
                    ? "Exportación instantánea sin espera (resumen, tareas y notas)"
                    : "Zero-wait export of current summary, tasks, topics & notes"}
                  onMouseEnter={soundHover}
                  onClick={() => {
                    soundTick();
                    generateInstantBoard();
                  }}
                >
                  <i class="fa fa-clipboard-list" aria-hidden="true"></i>
                  <span>{spanish ? "Tablero .md" : "Instant .md"}</span>
                </button>
                <button
                  type="button"
                  class={`export-custom-pill ${
                    customOpen.value ? "is-open" : ""
                  }`}
                  aria-expanded={customOpen.value}
                  onMouseEnter={soundHover}
                  onClick={() => {
                    soundToggle(!customOpen.value);
                    customOpen.value = !customOpen.value;
                  }}
                >
                  <i class="fa fa-pen" aria-hidden="true"></i>
                  <span>{spanish ? "A medida…" : "Custom…"}</span>
                </button>
              </div>
            </div>

            <div class="export-format-grid">
              {visibleGridPrompts.map((promptOption) => (
                <button
                  key={promptOption.id}
                  type="button"
                  class={`export-chip${
                    selectedPromptId.value === promptOption.id
                      ? " is-selected"
                      : ""
                  }`}
                  onMouseEnter={soundHover}
                  onClick={() => {
                    soundTick();
                    generateFromPreset(promptOption.id);
                  }}
                  disabled={loading.value}
                >
                  <span class="export-chip__icon-box" aria-hidden="true">
                    <i class={`fa ${promptOption.icon} export-chip__icon`}></i>
                  </span>
                  <span class="export-chip__label">{promptOption.label}</span>
                  <span
                    class="export-chip__desc"
                    title={promptOption.description}
                  >
                    {promptOption.short}
                  </span>
                </button>
              ))}
            </div>

            {extraPrompts.value.length > 0 && (
              <div class="flex justify-end">
                <button
                  type="button"
                  class="text-[11px] font-mono font-bold text-[var(--color-text-secondary)] hover:text-[var(--ink-carbon)] inline-flex items-center gap-1 cursor-pointer py-0.5"
                  onClick={() => {
                    soundTick();
                    showMoreFormats.value = !showMoreFormats.value;
                  }}
                >
                  <span>
                    {showMoreFormats.value
                      ? (spanish ? "Menos formatos" : "Fewer formats")
                      : (spanish
                        ? `Más formatos (${extraPrompts.value.length})`
                        : `More formats (${extraPrompts.value.length})`)}
                  </span>
                  <i
                    class={`fa fa-chevron-down transition-transform ${
                      showMoreFormats.value ? "rotate-180" : ""
                    }`}
                    aria-hidden="true"
                  />
                </button>
              </div>
            )}

            {/* Slide-o-Matic Presentation Channel — only surfaced upfront when the map has presentation substance */}
            {showDeckBanner.value && (
              <div
                class={`export-deck-banner ${
                  selectedPromptId.value === DECK_PROMPT_ID ? "is-selected" : ""
                }`}
              >
                <div class="flex items-center gap-2.5 min-w-0">
                  <span
                    class="export-chip__icon-box shrink-0"
                    aria-hidden="true"
                  >
                    <i class="fa fa-display export-chip__icon"></i>
                  </span>
                  <div class="min-w-0">
                    <div class="font-bold text-xs text-[var(--ink-carbon)] leading-tight">
                      Slide-o-Matic Deck
                    </div>
                    <div class="text-[11px] text-[var(--color-text-secondary)] leading-snug truncate">
                      {spanish
                        ? "Diapositivas, tablas y notas de orador listas para presentar"
                        : "Slides, charts, tables & speaker notes ready to present"}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  class="export-action-btn shrink-0"
                  disabled={loading.value}
                  onMouseEnter={soundHover}
                  onClick={() => {
                    soundTick();
                    generateFromPreset(DECK_PROMPT_ID);
                  }}
                >
                  <i class="fa fa-display" aria-hidden="true"></i>
                  <span>
                    {selectedPromptId.value === DECK_PROMPT_ID && deckUrl.value
                      ? (spanish ? "Regenerar" : "Rebuild")
                      : (spanish ? "Crear deck" : "Build slides")}
                  </span>
                </button>
              </div>
            )}

            {customOpen.value && (
              <div class="export-custom-body">
                <textarea
                  id="custom-prompt-input"
                  class="export-textarea h-24"
                  placeholder={spanish
                    ? "Describe cualquier documento — memo de entrega, reporte a cliente, protocolo de laboratorio…"
                    : "Describe any document — a handoff memo, client update, grant outline, project brief…"}
                  maxLength={5000}
                  value={customPrompt.value}
                  onInput={(e) =>
                    customPrompt.value =
                      (e.target as HTMLTextAreaElement).value}
                  autoFocus
                />
                <button
                  type="button"
                  class="btn btn--accent w-full"
                  onMouseEnter={soundHover}
                  onClick={() => {
                    soundTick();
                    generateFromCustom();
                  }}
                  disabled={loading.value || !customPrompt.value.trim()}
                >
                  <i class="fa fa-wand-magic-sparkles" aria-hidden="true"></i>
                  <span>
                    {spanish
                      ? "Generar exportación a medida"
                      : "Draft custom export"}
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* Loading state */}
          {loading.value && (
            <div
              class="export-loading-card"
              role="status"
              aria-live="polite"
            >
              <div class="export-loading-spinner" aria-hidden="true">
                <i class="fa fa-spinner fa-spin"></i>
              </div>
              <div class="export-loading-copy">
                <strong>
                  {spanish
                    ? `Preparando ${runningLabel.value}…`
                    : `Drafting ${runningLabel.value}…`}
                </strong>
                <span>
                  {spanish
                    ? "Conectando decisiones, temas, notas y tareas"
                    : "Pulling decisions, tasks, notes, and takeaways together"}
                </span>
              </div>
            </div>
          )}

          {/* Error Display */}
          {error.value && (
            <div class="export-note export-note--error" role="alert">
              <i class="fa fa-circle-exclamation" aria-hidden="true"></i>
              <span>{error.value}</span>
            </div>
          )}

          {/* Format-mismatch hint */}
          {formatHint.value && (
            <div class="export-note export-note--hint">
              <i class="fa fa-wand-magic-sparkles" aria-hidden="true"></i>
              <span>{formatHint.value}</span>
            </div>
          )}

          {/* Fresh or Restored Slide-o-Matic Deck Launch + QR */}
          {deckUrl.value && (
            <div class="space-y-2">
              <a
                href={deckUrl.value}
                target="_blank"
                rel="noopener"
                class="btn btn--accent w-full flex items-center justify-center gap-2"
              >
                <i class="fa fa-display" aria-hidden="true"></i>
                <span>
                  {spanish
                    ? "Abrir presentación en Slide-o-Matic"
                    : "Open in Slide-o-Matic"}
                </span>
                <i
                  class="fa fa-arrow-up-right-from-square text-[11px]"
                  aria-hidden="true"
                />
              </a>
              <ChonkyQrCard
                url={deckUrl.value}
                title={spanish
                  ? "Escanea para abrir en otro dispositivo"
                  : "Scan to open deck on phone or projector"}
                subtitle={spanish
                  ? "Abre la presentación directamente en otra pantalla"
                  : "Beam presentation directly to another screen"}
                badge="Slide-o-Matic"
                compact
              />
            </div>
          )}

          {/* Document & Slide Preview Studio */}
          {markdown.value && (
            <div class="export-preview">
              <div class="export-preview-bar">
                <div
                  class="export-mode-tabs"
                  role="tablist"
                  aria-label="Export view mode"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewMode.value === "rendered"}
                    class={`export-mode-tab ${
                      previewMode.value === "rendered" ? "is-active" : ""
                    }`}
                    onClick={() => {
                      previewMode.value = "rendered";
                    }}
                  >
                    <i
                      class={`fa ${
                        isDeckView.value ? "fa-display" : "fa-file-lines"
                      }`}
                      aria-hidden="true"
                    />
                    <span>
                      {isDeckView.value
                        ? (spanish ? "Diapositivas" : "Slides")
                        : (spanish ? "Vista" : "Preview")}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewMode.value === "raw"}
                    class={`export-mode-tab ${
                      previewMode.value === "raw" ? "is-active" : ""
                    }`}
                    onClick={() => {
                      previewMode.value = "raw";
                    }}
                  >
                    <i class="fa fa-pen" aria-hidden="true"></i>
                    <span>{isDeckView.value ? "JSON" : "Markdown"}</span>
                  </button>
                </div>

                {activeDraftId.value && (
                  <span class="export-draft-pill">
                    {spanish ? "Guardado" : "Saved draft"}
                  </span>
                )}
              </div>

              {/* Context-aware labeled action bar */}
              <div class="export-actions-bar">
                {isDeckView.value && deckUrl.value
                  ? (
                    <a
                      href={deckUrl.value}
                      target="_blank"
                      rel="noopener"
                      class="export-action-btn export-action-btn--primary"
                    >
                      <i class="fa fa-display" aria-hidden="true"></i>
                      <span>Slide-o-Matic</span>
                      <i
                        class="fa fa-arrow-up-right-from-square text-[10px]"
                        aria-hidden="true"
                      />
                    </a>
                  )
                  : null}
                <button
                  type="button"
                  class={`export-action-btn ${
                    isDeckView.value ? "" : "export-action-btn--primary"
                  }`}
                  onClick={copyToClipboard}
                >
                  <i
                    class={`fa ${justCopied.value ? "fa-check" : "fa-copy"}`}
                    aria-hidden="true"
                  />
                  <span>
                    {justCopied.value
                      ? (spanish ? "¡Copiado!" : "Copied!")
                      : (spanish ? "Copiar" : "Copy")}
                  </span>
                </button>
                <button
                  type="button"
                  class="export-action-btn tooltip-btn"
                  data-tip={selectedPromptId.value === DECK_PROMPT_ID
                    ? "Download Slide-o-Matic .json"
                    : "Download Markdown file"}
                  onClick={downloadExportFile}
                >
                  <i class="fa fa-download" aria-hidden="true"></i>
                  <span>
                    {selectedPromptId.value === DECK_PROMPT_ID
                      ? ".json"
                      : ".md"}
                  </span>
                </button>
                {selectedPromptId.value !== DECK_PROMPT_ID && (
                  <button
                    type="button"
                    class="export-action-btn tooltip-btn"
                    data-tip="Print or save as PDF"
                    onClick={downloadPDF}
                  >
                    <i class="fa fa-file-pdf" aria-hidden="true"></i>
                    <span>PDF</span>
                  </button>
                )}
                <button
                  type="button"
                  class="export-action-btn tooltip-btn"
                  data-tip={activeDraftId.value
                    ? "Update saved snapshot"
                    : "Keep snapshot in this map"}
                  onClick={saveOutput}
                >
                  <i class="fa fa-save" aria-hidden="true"></i>
                  <span>
                    {activeDraftId.value
                      ? (spanish ? "Actualizar" : "Update")
                      : (spanish ? "Guardar" : "Save")}
                  </span>
                </button>
                {selectedPromptId.value !== DECK_PROMPT_ID && (
                  <button
                    type="button"
                    class="export-action-btn tooltip-btn"
                    data-tip="Turn this export into a fresh map"
                    data-tip-align="right"
                    onClick={() => resampleText(markdown.value)}
                  >
                    <i class="fa fa-wand-magic-sparkles" aria-hidden="true"></i>
                    <span>Resample</span>
                  </button>
                )}
              </div>

              <div class="export-preview-body">
                {previewMode.value === "rendered" && isDeckView.value &&
                    parsedDeckSlides.value
                  ? (
                    <div class="space-y-2.5">
                      {parsedDeckSlides.value.map((slide, idx) => {
                        const sType = String(slide.type || "standard");
                        const badge = typeof slide.badge === "string" &&
                            slide.badge.trim()
                          ? slide.badge
                          : typeof slide.eyebrow === "string" &&
                              slide.eyebrow.trim()
                          ? slide.eyebrow
                          : sType.toUpperCase();
                        const titleText = typeof slide.title === "string"
                          ? slide.title
                          : typeof slide.headline === "string"
                          ? slide.headline
                          : typeof slide.quote === "string"
                          ? `“${slide.quote}”`
                          : `Slide ${idx + 1}`;
                        const subText = typeof slide.subtitle === "string"
                          ? slide.subtitle
                          : typeof slide.lead === "string"
                          ? slide.lead
                          : typeof slide.attribution === "string"
                          ? `— ${slide.attribution}`
                          : "";
                        const rawBody = Array.isArray(slide.body)
                          ? slide.body
                          : [];
                        const pillars = Array.isArray(slide.pillars)
                          ? (slide.pillars as Array<
                            { title?: string; copy?: string; body?: string }
                          >)
                          : [];
                        const splitLeft = slide.left &&
                            typeof slide.left === "object"
                          ? (slide.left as Record<string, unknown>)
                          : null;
                        const splitRight = slide.right &&
                            typeof slide.right === "object"
                          ? (slide.right as Record<string, unknown>)
                          : null;
                        const imageAlt = slide.image &&
                            typeof slide.image === "object" &&
                            typeof (slide.image as { alt?: unknown }).alt ===
                              "string"
                          ? (slide.image as { alt: string }).alt.trim()
                          : "";
                        const footnote = typeof slide.footnote === "string"
                          ? slide.footnote.trim()
                          : "";
                        const speakerNotes = typeof slide.notes === "string"
                          ? slide.notes.trim()
                          : "";

                        const renderColumnPreview = (
                          col: Record<string, unknown>,
                          fallbackLabel: string,
                        ) => {
                          const colBadge = typeof col.badge === "string"
                            ? col.badge
                            : fallbackLabel;
                          const colHead = typeof col.headline === "string"
                            ? col.headline
                            : "";
                          const colLines = Array.isArray(col.body)
                            ? col.body.filter((x): x is string =>
                              typeof x === "string"
                            )
                            : [];
                          return (
                            <div class="p-2 rounded-lg bg-[var(--surface-white-warm)] border border-[var(--line-ink)]/30 space-y-1">
                              <div class="text-[10px] font-mono font-bold uppercase text-[var(--color-text-secondary)]">
                                {colBadge}
                              </div>
                              {colHead && (
                                <div class="text-xs font-bold text-[var(--ink-carbon)] leading-snug">
                                  {colHead}
                                </div>
                              )}
                              {colLines.length > 0 && (
                                <ul class="space-y-0.5 text-[11px] text-[var(--ink-carbon)] list-disc pl-3.5">
                                  {colLines.map((ln, ci) => (
                                    <li key={ci}>
                                      {ln.replace(/^\s*[-•]\s+/, "")}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                          );
                        };

                        return (
                          <div key={idx} class="export-slide-card">
                            <div class="flex items-center justify-between gap-2 mb-1">
                              <span class="text-[10px] font-mono font-black uppercase tracking-wide px-1.5 py-0.5 rounded bg-[var(--surface-white-warm)] border border-[var(--line-ink)]/40 text-[var(--ink-carbon)]">
                                {idx + 1} · {badge}
                              </span>
                              <span class="text-[10px] font-mono text-[var(--color-text-secondary)]">
                                {sType}
                              </span>
                            </div>
                            <div class="font-bold text-sm text-[var(--ink-carbon)] leading-snug">
                              {titleText}
                            </div>
                            {subText && (
                              <p class="text-xs text-[var(--color-text-secondary)] mt-0.5">
                                {subText}
                              </p>
                            )}

                            {/* Body entries: prose, bullets, subheadings & inline visual representers */}
                            {rawBody.length > 0 && (
                              <div class="mt-1.5 space-y-1.5">
                                {rawBody.map((entry, bi) => {
                                  if (typeof entry === "string") {
                                    const headingMatch = entry.match(
                                      /^\s*#{2,3}\s+(.+)$/,
                                    );
                                    if (headingMatch) {
                                      return (
                                        <div
                                          key={bi}
                                          class="text-xs font-bold text-[var(--ink-carbon)] pt-1"
                                        >
                                          {headingMatch[1]}
                                        </div>
                                      );
                                    }
                                    const bulletMatch = entry.match(
                                      /^\s*[-•]\s+(.+)$/,
                                    );
                                    if (bulletMatch) {
                                      return (
                                        <div
                                          key={bi}
                                          class="flex items-baseline gap-1.5 text-xs text-[var(--ink-carbon)] pl-1"
                                        >
                                          <span
                                            class="text-[10px] font-black text-[var(--color-text-secondary)]"
                                            aria-hidden="true"
                                          >
                                            •
                                          </span>
                                          <span>{bulletMatch[1]}</span>
                                        </div>
                                      );
                                    }
                                    return (
                                      <p
                                        key={bi}
                                        class="text-xs text-[var(--ink-carbon)] leading-snug"
                                      >
                                        {entry}
                                      </p>
                                    );
                                  }

                                  if (
                                    entry && typeof entry === "object" &&
                                    !Array.isArray(entry)
                                  ) {
                                    const obj = entry as Record<
                                      string,
                                      unknown
                                    >;
                                    if (obj.chart && Array.isArray(obj.items)) {
                                      const items = obj.items as Array<
                                        { label: string; value: number }
                                      >;
                                      const unit = typeof obj.unit === "string"
                                        ? obj.unit
                                        : "";
                                      const prefix =
                                        typeof obj.prefix === "string"
                                          ? obj.prefix
                                          : "";
                                      return (
                                        <div
                                          key={bi}
                                          class="p-2 rounded-lg bg-[var(--surface-white-warm)] border border-[var(--line-ink)]/35 space-y-1"
                                        >
                                          <div class="text-[10px] font-mono font-bold uppercase text-[var(--color-text-secondary)] flex items-center gap-1">
                                            <i
                                              class="fa fa-chart-simple"
                                              aria-hidden="true"
                                            />
                                            <span>
                                              {typeof obj.title === "string"
                                                ? obj.title
                                                : `${String(obj.chart)} chart`}
                                            </span>
                                          </div>
                                          <div class="flex flex-wrap gap-1.5">
                                            {items.map((it, ci) => (
                                              <span
                                                key={ci}
                                                class="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[var(--surface-cream)] border border-[var(--line-ink)]/25 text-[var(--ink-carbon)]"
                                              >
                                                {it.label}:{" "}
                                                <strong>
                                                  {prefix}
                                                  {it.value}
                                                  {unit}
                                                </strong>
                                              </span>
                                            ))}
                                          </div>
                                        </div>
                                      );
                                    }

                                    if (
                                      obj.table &&
                                      typeof obj.table === "object"
                                    ) {
                                      const tbl = obj.table as {
                                        title?: string;
                                        headers?: string[];
                                        rows?: string[][];
                                      };
                                      const headers = tbl.headers ?? [];
                                      const rows = tbl.rows ?? [];
                                      return (
                                        <div
                                          key={bi}
                                          class="rounded-lg overflow-x-auto border border-[var(--line-ink)]/35 bg-[var(--surface-white-warm)]"
                                        >
                                          <table class="w-full text-[11px] border-collapse">
                                            {headers.length > 0 && (
                                              <thead>
                                                <tr class="bg-[var(--surface-cream)] border-b border-[var(--line-ink)]/30">
                                                  {headers.map((h, hi) => (
                                                    <th
                                                      key={hi}
                                                      class="text-left font-bold px-2 py-1 text-[var(--ink-carbon)]"
                                                    >
                                                      {h}
                                                    </th>
                                                  ))}
                                                </tr>
                                              </thead>
                                            )}
                                            <tbody>
                                              {rows.map((r, ri) => (
                                                <tr
                                                  key={ri}
                                                  class="border-b last:border-b-0 border-[var(--line-ink)]/15"
                                                >
                                                  {r.map((c, ci) => (
                                                    <td
                                                      key={ci}
                                                      class="px-2 py-1 text-[var(--ink-carbon)]"
                                                    >
                                                      {c}
                                                    </td>
                                                  ))}
                                                </tr>
                                              ))}
                                            </tbody>
                                          </table>
                                        </div>
                                      );
                                    }

                                    if (typeof obj.callout === "string") {
                                      return (
                                        <div
                                          key={bi}
                                          class="p-2 rounded-lg bg-[var(--surface-white-warm)] border-l-4 border-[var(--ink-carbon)] text-xs space-y-0.5"
                                        >
                                          {typeof obj.title === "string" && (
                                            <div class="font-bold text-[var(--ink-carbon)]">
                                              {obj.title}
                                            </div>
                                          )}
                                          <div class="text-[11px] text-[var(--color-text-secondary)]">
                                            {String(obj.body ?? "")}
                                          </div>
                                        </div>
                                      );
                                    }

                                    if (typeof obj.code === "string") {
                                      return (
                                        <pre
                                          key={bi}
                                          class="p-2 rounded-lg bg-[var(--surface-white-warm)] border border-[var(--line-ink)]/30 text-[11px] font-mono overflow-x-auto text-[var(--ink-carbon)]"
                                        >
                                          <code>{obj.code}</code>
                                        </pre>
                                      );
                                    }
                                  }

                                  return null;
                                })}
                              </div>
                            )}

                            {/* Split columns */}
                            {sType === "split" && splitLeft && splitRight && (
                              <div class="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                {renderColumnPreview(splitLeft, "Left")}
                                {renderColumnPreview(splitRight, "Right")}
                              </div>
                            )}

                            {/* Pillars */}
                            {pillars.length > 0 && (
                              <div class="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                {pillars.map((pil, pi) => {
                                  const pilCopy = pil.copy ?? pil.body ?? "";
                                  return (
                                    <div
                                      key={pi}
                                      class="p-2 rounded-lg bg-[var(--surface-white-warm)] border border-[var(--line-ink)]/30"
                                    >
                                      <div class="text-xs font-bold text-[var(--ink-carbon)]">
                                        {pil.title}
                                      </div>
                                      {pilCopy && (
                                        <div class="text-[11px] text-[var(--color-text-secondary)] mt-0.5 leading-snug">
                                          {pilCopy}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {/* Image placeholder cue + footnote + presenter notes */}
                            {(imageAlt || footnote || speakerNotes) && (
                              <div class="mt-2 pt-1.5 border-t border-[var(--line-ink)]/20 space-y-1 text-[11px] text-[var(--color-text-secondary)]">
                                {imageAlt && (
                                  <div class="inline-flex items-center gap-1 font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--surface-white-warm)] border border-[var(--line-ink)]/25">
                                    <i
                                      class="fa fa-image"
                                      aria-hidden="true"
                                    />
                                    <span>Visual slot: “{imageAlt}”</span>
                                  </div>
                                )}
                                {footnote && (
                                  <div class="italic">{footnote}</div>
                                )}
                                {speakerNotes && (
                                  <div class="leading-snug">
                                    <strong class="text-[var(--ink-carbon)]">
                                      Notes:
                                    </strong>{" "}
                                    {speakerNotes}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )
                  : previewMode.value === "rendered"
                  ? (
                    <div
                      class="export-rendered-sheet"
                      dangerouslySetInnerHTML={{ __html: renderedPreviewHtml }}
                    />
                  )
                  : (
                    <textarea
                      value={markdown.value}
                      onInput={(e) => {
                        const val = (e.target as HTMLTextAreaElement).value;
                        markdown.value = val;
                        if (selectedPromptId.value === DECK_PROMPT_ID) {
                          void refreshDeckUrlFromContent(val);
                        }
                      }}
                      spellcheck={false}
                      aria-label="Generated export (editable)"
                      class="export-textarea export-preview-editor"
                    />
                  )}
              </div>
            </div>
          )}

          {/* Warm inviting empty state when no export has run yet */}
          {!markdown.value && !loading.value &&
            !error.value &&
            savedOutputs.value.length === 0 && (
            <div class="export-empty-card">
              <div class="export-empty-icon" aria-hidden="true">
                <i class="fa fa-file-lines"></i>
              </div>
              <h4>
                {spanish
                  ? "Convierte este mapa en un entregable listo"
                  : "Turn this map into a finished artifact"}
              </h4>
              <p>
                {showDeckBanner.value
                  ? (spanish
                    ? "Elige un formato arriba, exporta el tablero al instante en Markdown o crea una presentación lista en Slide-o-Matic."
                    : "Tap any format above, grab instant board Markdown, or build a presentation deck straight into Slide-o-Matic.")
                  : (spanish
                    ? "Elige un formato arriba o exporta el tablero al instante en Markdown."
                    : "Tap any format above or grab instant board Markdown in one click.")}
              </p>
            </div>
          )}

          {/* Saved snapshots */}
          {savedOutputs.value.length > 0 && (
            <div class="export-snaps pt-3">
              <div class="export-snaps-header">
                <span class="inline-flex items-center gap-1.5">
                  <i class="fa fa-box-archive" aria-hidden="true"></i>
                  <span>
                    {spanish ? "Versiones guardadas" : "Saved snapshots"}
                  </span>
                </span>
                <span class="card-header-count">
                  {savedOutputs.value.length}
                </span>
              </div>
              <div class="space-y-2">
                {savedOutputs.value.map((output) => {
                  const isActive = activeDraftId.value === output.id;
                  return (
                    <div
                      key={output.id}
                      class={`export-snap ${isActive ? "is-active" : ""}`}
                    >
                      <div class="flex justify-between items-start gap-2 mb-1.5">
                        <div class="flex-1 min-w-0">
                          <p class="export-snap-label truncate">
                            {output.title || output.prompt}
                            {isActive
                              ? (spanish ? " · activo" : " · active")
                              : ""}
                          </p>
                          <p class="export-snap-date">
                            {output.prompt} ·{" "}
                            {new Date(output.created_at).toLocaleDateString(
                              undefined,
                              {
                                month: "short",
                                day: "numeric",
                                hour: "numeric",
                                minute: "2-digit",
                              },
                            )}
                          </p>
                        </div>
                        <div class="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            class="card-icon-btn tooltip-btn"
                            onClick={() => void loadDraft(output, "raw")}
                            data-tip="Edit source"
                            data-tip-align="right"
                            aria-label="Edit snapshot source"
                          >
                            <i class="fa fa-pen" aria-hidden="true"></i>
                          </button>
                          <button
                            type="button"
                            class="card-icon-btn tooltip-btn"
                            onClick={() => copySavedOutput(output.content)}
                            data-tip="Copy"
                            data-tip-align="right"
                            aria-label="Copy snapshot"
                          >
                            <i class="fa fa-copy" aria-hidden="true"></i>
                          </button>
                          {output.prompt !== "Deck" && (
                            <button
                              type="button"
                              class="card-icon-btn tooltip-btn"
                              onClick={() => resampleText(output.content)}
                              data-tip="Resample into a fresh map"
                              data-tip-align="right"
                              aria-label="Resample snapshot"
                            >
                              <i
                                class="fa fa-wand-magic-sparkles"
                                aria-hidden="true"
                              />
                            </button>
                          )}
                          <button
                            type="button"
                            class="card-icon-btn card-icon-btn--quiet tooltip-btn"
                            onClick={() => deleteOutput(output.id)}
                            data-tip="Remove snapshot"
                            data-tip-align="right"
                            aria-label="Remove snapshot"
                          >
                            <i class="fa fa-trash-can" aria-hidden="true"></i>
                          </button>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void loadDraft(output, "rendered")}
                        class="export-snap-body line-clamp-2"
                        aria-label="Open snapshot preview"
                      >
                        {output.content.replace(/^#+\s*/gm, "").substring(
                          0,
                          160,
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
