// Presentational Slide-o-Matic visual deck card renderer for Export Studio.

export interface DeckSlidePreviewProps {
  slides: Record<string, unknown>[];
}

function SplitColumnPreview({
  col,
  fallbackLabel,
}: {
  col: Record<string, unknown>;
  fallbackLabel: string;
}) {
  const colBadge = typeof col.badge === "string" ? col.badge : fallbackLabel;
  const colHead = typeof col.headline === "string" ? col.headline : "";
  const colLines = Array.isArray(col.body)
    ? col.body.filter((x): x is string => typeof x === "string")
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
            <li key={ci}>{ln.replace(/^\s*[-•]\s+/, "")}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SlideBodyEntry({ entry }: { entry: unknown }) {
  if (typeof entry === "string") {
    const headingMatch = entry.match(/^\s*#{2,3}\s+(.+)$/);
    if (headingMatch) {
      return (
        <div class="text-xs font-bold text-[var(--ink-carbon)] pt-1">
          {headingMatch[1]}
        </div>
      );
    }
    const bulletMatch = entry.match(/^\s*[-•]\s+(.+)$/);
    if (bulletMatch) {
      return (
        <div class="flex items-baseline gap-1.5 text-xs text-[var(--ink-carbon)] pl-1">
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
      <p class="text-xs text-[var(--ink-carbon)] leading-snug">
        {entry}
      </p>
    );
  }

  if (entry && typeof entry === "object" && !Array.isArray(entry)) {
    const obj = entry as Record<string, unknown>;
    if (obj.chart && Array.isArray(obj.items)) {
      const items = obj.items as Array<{ label: string; value: number }>;
      const unit = typeof obj.unit === "string" ? obj.unit : "";
      const prefix = typeof obj.prefix === "string" ? obj.prefix : "";
      return (
        <div class="p-2 rounded-lg bg-[var(--surface-white-warm)] border border-[var(--line-ink)]/35 space-y-1">
          <div class="text-[10px] font-mono font-bold uppercase text-[var(--color-text-secondary)] flex items-center gap-1">
            <i class="fa fa-chart-simple" aria-hidden="true" />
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

    if (obj.table && typeof obj.table === "object") {
      const tbl = obj.table as {
        title?: string;
        headers?: string[];
        rows?: string[][];
      };
      const headers = tbl.headers ?? [];
      const rows = tbl.rows ?? [];
      return (
        <div class="rounded-lg overflow-x-auto border border-[var(--line-ink)]/35 bg-[var(--surface-white-warm)]">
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
                    <td key={ci} class="px-2 py-1 text-[var(--ink-carbon)]">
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
        <div class="p-2 rounded-lg bg-[var(--surface-white-warm)] border-l-4 border-[var(--ink-carbon)] text-xs space-y-0.5">
          {typeof obj.title === "string" && (
            <div class="font-bold text-[var(--ink-carbon)]">{obj.title}</div>
          )}
          <div class="text-[11px] text-[var(--color-text-secondary)]">
            {String(obj.body ?? "")}
          </div>
        </div>
      );
    }

    if (typeof obj.code === "string") {
      return (
        <pre class="p-2 rounded-lg bg-[var(--surface-white-warm)] border border-[var(--line-ink)]/30 text-[11px] font-mono overflow-x-auto text-[var(--ink-carbon)]">
          <code>{obj.code}</code>
        </pre>
      );
    }
  }

  return null;
}

export default function DeckSlidePreview({ slides }: DeckSlidePreviewProps) {
  return (
    <div class="space-y-2.5">
      {slides.map((slide, idx) => {
        const sType = String(slide.type || "standard");
        const badge = typeof slide.badge === "string" && slide.badge.trim()
          ? slide.badge
          : typeof slide.eyebrow === "string" && slide.eyebrow.trim()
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
        const rawBody = Array.isArray(slide.body) ? slide.body : [];
        const pillars = Array.isArray(slide.pillars)
          ? (slide.pillars as Array<
            { title?: string; copy?: string; body?: string }
          >)
          : [];
        const splitLeft = slide.left && typeof slide.left === "object"
          ? (slide.left as Record<string, unknown>)
          : null;
        const splitRight = slide.right && typeof slide.right === "object"
          ? (slide.right as Record<string, unknown>)
          : null;
        const imageAlt = slide.image &&
            typeof slide.image === "object" &&
            typeof (slide.image as { alt?: unknown }).alt === "string"
          ? (slide.image as { alt: string }).alt.trim()
          : "";
        const footnote = typeof slide.footnote === "string"
          ? slide.footnote.trim()
          : "";
        const speakerNotes = typeof slide.notes === "string"
          ? slide.notes.trim()
          : "";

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
                {rawBody.map((entry, bi) => (
                  <SlideBodyEntry key={bi} entry={entry} />
                ))}
              </div>
            )}

            {/* Split columns */}
            {sType === "split" && splitLeft && splitRight && (
              <div class="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                <SplitColumnPreview col={splitLeft} fallbackLabel="Left" />
                <SplitColumnPreview col={splitRight} fallbackLabel="Right" />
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
                    <i class="fa fa-image" aria-hidden="true" />
                    <span>Visual slot: “{imageAlt}”</span>
                  </div>
                )}
                {footnote && <div class="italic">{footnote}</div>}
                {speakerNotes && (
                  <div class="leading-snug">
                    <strong class="text-[var(--ink-carbon)]">Notes:</strong>
                    {" "}
                    {speakerNotes}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
