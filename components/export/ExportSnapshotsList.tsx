// Presentational saved export snapshots list for Export Studio.

import type { ExportSnapshot } from "../../core/storage/exportSnapshots.ts";

export interface ExportSnapshotsListProps {
  snapshots: ExportSnapshot[];
  activeDraftId: string | null;
  spanish: boolean;
  onEditSource: (snapshot: ExportSnapshot) => void;
  onOpenPreview: (snapshot: ExportSnapshot) => void;
  onCopy: (content: string) => void;
  onResample: (content: string) => void;
  onDelete: (id: string) => void;
}

export default function ExportSnapshotsList({
  snapshots,
  activeDraftId,
  spanish,
  onEditSource,
  onOpenPreview,
  onCopy,
  onResample,
  onDelete,
}: ExportSnapshotsListProps) {
  if (snapshots.length === 0) return null;

  return (
    <div class="export-snaps pt-3">
      <div class="export-snaps-header">
        <span class="inline-flex items-center gap-1.5">
          <i class="fa fa-box-archive" aria-hidden="true"></i>
          <span>{spanish ? "Versiones guardadas" : "Saved snapshots"}</span>
        </span>
        <span class="card-header-count">{snapshots.length}</span>
      </div>
      <div class="space-y-2">
        {snapshots.map((output) => {
          const isActive = activeDraftId === output.id;
          return (
            <div
              key={output.id}
              class={`export-snap ${isActive ? "is-active" : ""}`}
            >
              <div class="flex justify-between items-start gap-2 mb-1.5">
                <div class="flex-1 min-w-0">
                  <p class="export-snap-label truncate">
                    {output.title || output.prompt}
                    {isActive ? (spanish ? " · activo" : " · active") : ""}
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
                    onClick={() => onEditSource(output)}
                    data-tip="Edit source"
                    data-tip-align="right"
                    aria-label="Edit snapshot source"
                  >
                    <i class="fa fa-pen" aria-hidden="true"></i>
                  </button>
                  <button
                    type="button"
                    class="card-icon-btn tooltip-btn"
                    onClick={() => onCopy(output.content)}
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
                      onClick={() => onResample(output.content)}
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
                    onClick={() => onDelete(output.id)}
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
                onClick={() => onOpenPreview(output)}
                class="export-snap-body line-clamp-2"
                aria-label="Open snapshot preview"
              >
                {output.content.replace(/^#+\s*/gm, "").substring(0, 160)}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
