/**
 * CardHeader — shared `.dashboard-card-header` shell for dashboard cards and
 * optional module tiles.
 *
 * Callers MUST pass full literal `fa-*` icon classes (e.g. `icon="fa-comment"`)
 * so `scripts/build-fa-subset.py`'s text scanner keeps every glyph in the
 * self-hosted Font Awesome subset.
 */

import type { ComponentChildren } from "preact";
import { hideModule } from "@signals/moduleStore.ts";

export interface CardHeaderHideControl {
  moduleId: string;
  label: string;
  onHide?: () => void;
}

export interface CardHeaderProps {
  /** Full literal `fa-*` icon class (e.g. `"fa-comment"`). */
  icon: string;
  title: string;
  /** Optional counter badge rendered inside `.card-header-count`. */
  count?: number | string | null | false;
  /** Optional extra element inside `.card-header-title` after title/count (e.g. live sound meter). */
  titleExtra?: ComponentChildren;
  /** Optional tooltip on `.card-header-title`. */
  titleTip?: string;
  /** Card-specific action buttons rendered before `sizeControl` and `hideControl`. */
  actions?: ComponentChildren;
  /** Optional inline S/M/L size cycler control. */
  sizeControl?: ComponentChildren;
  /** Optional `[×]` hide button; defaults to `hideModule(moduleId)` when `onHide` is omitted. */
  hideControl?: CardHeaderHideControl | null | false;
  /** Optional extra classes appended to `.dashboard-card-header`. */
  className?: string;
}

export default function CardHeader({
  icon,
  title,
  count,
  titleExtra,
  titleTip,
  actions,
  sizeControl,
  hideControl,
  className,
}: CardHeaderProps) {
  const showCount = count !== undefined && count !== null && count !== false &&
    count !== "";

  return (
    <div
      class={className
        ? `dashboard-card-header ${className}`
        : "dashboard-card-header"}
    >
      <div class="card-header-title" data-tip={titleTip}>
        <span class="card-header-icon" aria-hidden="true">
          <i class={`fa ${icon}`}></i>
        </span>
        <h3 class="card-header-heading">{title}</h3>
        {showCount && <span class="card-header-count">{count}</span>}
        {titleExtra}
      </div>
      <div class="card-header-actions">
        {actions}
        {sizeControl}
        {hideControl && (
          <button
            type="button"
            onClick={() =>
              hideControl.onHide
                ? hideControl.onHide()
                : hideModule(hideControl.moduleId)}
            class="card-header-btn--ghost"
            data-tip="Hide card"
            data-tip-align="right"
            aria-label={hideControl.label}
          >
            <i class="fa fa-xmark" aria-hidden="true"></i>
          </button>
        )}
      </div>
    </div>
  );
}
