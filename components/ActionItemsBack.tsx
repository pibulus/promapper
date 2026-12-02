/**
 * ActionItemsBack — the flip side of the Action Items card.
 *
 * Calm at-a-glance utility: progress, per-person load, an overdue/due-soon
 * nudge, and bulk actions. Presentational — the front card owns the data +
 * mutations; this composes from the shared `.card-back-*` vocabulary so all
 * card backs stay consistent (no per-card style reinvention).
 */

import { copyToClipboard, showToast } from "../utils/toast.ts";
import { localDateISO } from "@core/storage/dates.ts";
import { conversationData } from "@signals/conversationStore.ts";
import { createBestShareLink } from "@core/storage/shareService.ts";
import { speakerColor } from "@core/theme/speakerColors.ts";

interface ActionItem {
  id: string;
  description: string;
  assignee: string | null;
  due_date: string | null;
  status: "pending" | "completed";
}

interface ActionItemsBackProps {
  items: ActionItem[];
  onMarkAllDone: () => void;
  onClearDone: () => void;
}

/** Plain-text summary for sharing/pasting (open grouped by person, then done). */
function buildSummary(items: ActionItem[]): string {
  const open = items.filter((i) => i.status === "pending");
  const done = items.filter((i) => i.status === "completed");
  const lines: string[] = [
    `Action items — ${done.length}/${items.length} done`,
    "",
  ];
  if (open.length) {
    lines.push("Open:");
    for (const i of open) {
      const who = i.assignee?.trim() ? ` (@${i.assignee.trim()})` : "";
      const due = i.due_date ? ` [due ${i.due_date}]` : "";
      lines.push(`- ${i.description}${who}${due}`);
    }
    lines.push("");
  }
  if (done.length) {
    lines.push("Done:");
    for (const i of done) lines.push(`- ${i.description}`);
  }
  return lines.join("\n").trim();
}

/**
 * ZipList's import link decodes with plain atob, so the payload must be
 * Latin-1. Smart punctuation gets ASCII equivalents; anything else non-Latin-1
 * (emoji, CJK) is dropped rather than arriving as mojibake.
 */
function toLatin1(s: string): string {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    // deno-lint-ignore no-control-regex
    .replace(/[^\x00-\xFF]/g, "")
    .trim();
}

/**
 * Open the action items as a ready-to-import ZipList checklist — the map
 * stays the archive, the list goes in your pocket. ZipList's /import route
 * shows its own confirm dialog; schema is its own share format:
 * {name, items:[{text, checked}]} base64 in the #listdata= fragment.
 * ProMapper #tags in descriptions ride along — ZipList parses them natively.
 */
function sendToZipList(items: ActionItem[]) {
  const name = toLatin1(conversationData.value?.conversation?.title ?? "") ||
    "Action items";
  const payload = {
    name,
    items: items.map((i) => ({
      text: toLatin1(i.description),
      checked: i.status === "completed",
    })).filter((i) => i.text),
  };
  if (payload.items.length === 0) {
    showToast("Nothing here ZipList can carry — try adding items", "warning");
    return;
  }
  try {
    const encoded = btoa(JSON.stringify(payload));
    globalThis.open(
      `https://ziplist.app/import#listdata=${encoded}`,
      "_blank",
      "noopener",
    );
  } catch (error) {
    console.error("ZipList handoff failed:", error);
    showToast("Couldn't package that list — try again", "error");
  }
}

/**
 * Share just one person's slice: a snapshot share whose actionItems are
 * filtered to that assignee, with filter metadata so the shared view says so.
 */
async function shareAssigneeItems(who: string) {
  const data = conversationData.value;
  if (!data) return;
  const matches = (assignee: string | null | undefined) =>
    (assignee?.trim() || "Unassigned") === who;
  const filtered = {
    ...data,
    actionItems: data.actionItems.filter((i) => matches(i.assignee)),
  };
  try {
    const result = await createBestShareLink(filtered, 30, {
      filter: { assignee: who },
    });
    if (result.mode === "local-only") {
      showToast(
        result.warning ?? "Couldn't create a portable link right now",
        "warning",
      );
      return;
    }
    const copied = await copyToClipboard(result.url);
    if (copied) {
      showToast(`That's ${who}'s items — link ready to paste`, "info");
    }
  } catch (error) {
    console.error("Assignee share failed:", error);
    showToast("Couldn't create that share — try again", "error");
  }
}

export default function ActionItemsBack(
  { items, onMarkAllDone, onClearDone }: ActionItemsBackProps,
) {
  const total = items.length;
  const done = items.filter((i) => i.status === "completed").length;
  const pending = total - done;
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  const speakers = conversationData.value?.transcript?.speakers ?? [];

  // Per-person open load (pending only — "who still owes what"), most-loaded first.
  const byPerson = new Map<string, number>();
  for (const i of items) {
    if (i.status !== "pending") continue;
    const who = i.assignee?.trim() || "Unassigned";
    byPerson.set(who, (byPerson.get(who) ?? 0) + 1);
  }
  const people = [...byPerson.entries()].sort((a, b) => b[1] - a[1]);
  const maxLoad = people.reduce((m, [, n]) => Math.max(m, n), 0);

  // Timeliness nudge (pending only).
  const todayISO = localDateISO(0);
  const soonISO = localDateISO(2);
  const overdue =
    items.filter((i) =>
      i.status === "pending" && i.due_date && i.due_date < todayISO
    ).length;
  const dueSoon =
    items.filter((i) =>
      i.status === "pending" && i.due_date && i.due_date >= todayISO &&
      i.due_date <= soonISO
    ).length;

  return (
    <div class="dashboard-card">
      <div class="dashboard-card-header">
        <div class="card-header-title">
          <span class="card-header-icon" aria-hidden="true">
            <i class="fa fa-chart-simple"></i>
          </span>
          <h3 class="card-header-heading">Overview</h3>
          {total > 0 && (
            <span class="card-header-count">
              {done}/{total} done
            </span>
          )}
        </div>
        <div class="card-header-actions">
          <button
            type="button"
            onClick={() => copyToClipboard(buildSummary(items))}
            class="cursor-pointer"
            data-tip="Copy task summary"
            data-tip-align="right"
            aria-label="Copy task summary"
            disabled={total === 0}
          >
            <i class="fa fa-copy" aria-hidden="true"></i>
          </button>
        </div>
      </div>
      <div class="dashboard-card-body">
        {total === 0
          ? (
            <div class="empty-state">
              <div class="empty-state-icon">
                <i class="fa fa-chart-simple" aria-hidden="true"></i>
              </div>
              <div class="empty-state-text">Nothing to summarize yet</div>
            </div>
          )
          : (
            <div class="card-back-sections">
              {/* Top KPI strip + Progress bar */}
              <div>
                <div
                  class="card-back-kpi-grid"
                  style={{ marginBottom: "0.45rem" }}
                >
                  <div class="card-back-kpi">
                    <span class="card-back-kpi__value">{done}</span>
                    <span class="card-back-kpi__label">Done</span>
                  </div>
                  <div class="card-back-kpi">
                    <span class="card-back-kpi__value">{pending}</span>
                    <span class="card-back-kpi__label">Open</span>
                  </div>
                  <div class="card-back-kpi">
                    <span class="card-back-kpi__value">{pct}%</span>
                    <span class="card-back-kpi__label">Complete</span>
                  </div>
                </div>
                <div class="card-back-bar">
                  <div
                    class="card-back-bar-fill"
                    style={{ "--fill": `${pct}%` }}
                  />
                </div>
              </div>

              {/* Timeliness nudge — only when there's something to flag. */}
              {(overdue > 0 || dueSoon > 0) && (
                <div class="flex flex-wrap gap-2">
                  {overdue > 0 && (
                    <span class="action-status-pill">
                      {overdue} overdue
                    </span>
                  )}
                  {dueSoon > 0 && (
                    <span class="action-status-pill">
                      {dueSoon} due soon
                    </span>
                  )}
                </div>
              )}

              {/* Per-person open load, as proportion bars. */}
              <div>
                <div class="card-back-label" style={{ marginBottom: "0.5rem" }}>
                  Open by person
                </div>
                {people.length === 0
                  ? (
                    <p
                      style={{
                        fontSize: "var(--small-size)",
                        color: "var(--color-text-secondary)",
                      }}
                    >
                      All clear — nothing pending{" "}
                      <i class="fa fa-champagne-glasses" aria-hidden="true"></i>
                    </p>
                  )
                  : (
                    <div class="flex flex-col gap-1.5">
                      {people.map(([who, count]) => {
                        const isUnassigned = who === "Unassigned";
                        const color = isUnassigned
                          ? "var(--ink-muted, #6b6860)"
                          : speakerColor(who, speakers);
                        return (
                          <div key={who}>
                            <div
                              class="card-back-stat"
                              style={{ marginBottom: "0.2rem" }}
                            >
                              <span class="truncate flex items-center gap-1.5">
                                <span
                                  class="w-2 h-2 rounded-full shrink-0"
                                  style={{ backgroundColor: color }}
                                  aria-hidden="true"
                                />
                                {who}
                              </span>
                              <span class="flex items-center gap-1">
                                <button
                                  type="button"
                                  class="card-back-person-share"
                                  aria-label={`Share ${who}'s items as a link`}
                                  data-tip={`Share ${who}'s items`}
                                  data-tip-align="right"
                                  onClick={() => shareAssigneeItems(who)}
                                >
                                  <i class="fa fa-link" aria-hidden="true" />
                                </button>
                                <span class="card-back-stat-value">
                                  {count}
                                </span>
                              </span>
                            </div>
                            <div class="card-back-bar">
                              <div
                                class="card-back-bar-fill"
                                style={{
                                  "--fill": `${
                                    maxLoad === 0
                                      ? 0
                                      : Math.round((count / maxLoad) * 100)
                                  }%`,
                                  backgroundColor: color,
                                }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
              </div>

              {/* Labelled bulk actions — clear verbs instead of 4 cryptic header icons */}
              <div class="card-back-actions">
                <div class="card-back-actions__row">
                  <button
                    type="button"
                    onClick={onMarkAllDone}
                    class="card-back-btn"
                    disabled={pending === 0}
                  >
                    <i class="fa fa-check-double" aria-hidden="true"></i>
                    <span>Mark all done</span>
                  </button>
                  <button
                    type="button"
                    onClick={onClearDone}
                    class="card-back-btn is-danger"
                    disabled={done === 0}
                  >
                    <i class="fa fa-broom" aria-hidden="true"></i>
                    <span>Clear done</span>
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => sendToZipList(items)}
                  class="card-back-btn"
                  disabled={total === 0}
                >
                  <i class="fa fa-paper-plane" aria-hidden="true"></i>
                  <span>Send to ZipList</span>
                </button>
              </div>
            </div>
          )}
      </div>
    </div>
  );
}
