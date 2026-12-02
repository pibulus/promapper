/**
 * CardSizeButton — compact inline 3-state card height cycler (S / M / L).
 * Replaces the old protruding top-middle .board-grip tab inside card headers.
 */

import { type BoardSize, NEXT_SIZE } from "@utils/boardLayout.ts";

export const CARD_SIZE_LABELS: Record<BoardSize, "S" | "M" | "L"> = {
  small: "S",
  medium: "M",
  tall: "L",
};

const SIZE_LEVELS: Record<BoardSize, number> = {
  small: 1,
  medium: 2,
  tall: 3,
};

const BAR_Y = [2, 6, 10] as const;

export interface CardSizeButtonProps {
  /** Current board row-span size for the cell. */
  size: BoardSize;
  /** Advance the cell through small → medium → tall → small. */
  onCycle: () => void;
  /** Optional arrow-key card reorder handler. */
  onKeyDown?: (event: KeyboardEvent) => void;
}

/** Tactile 3-bar size indicator button rendered in a card header's right utility cluster. */
export default function CardSizeButton(
  { size, onCycle, onKeyDown }: CardSizeButtonProps,
) {
  const badge = CARD_SIZE_LABELS[size];
  const nextBadge = CARD_SIZE_LABELS[NEXT_SIZE[size]];
  const level = SIZE_LEVELS[size];

  return (
    <button
      type="button"
      class="card-size-btn"
      data-no-drag
      data-size={size}
      data-tip={`Size: ${badge} → ${nextBadge}`}
      data-tip-align="right"
      aria-label={`Card size ${badge} — switch to ${nextBadge}. Arrow keys move card`}
      onClick={(e) => {
        e.stopPropagation();
        onCycle();
      }}
      onKeyDown={onKeyDown}
    >
      <svg
        class="card-size-btn__icon"
        width="14"
        height="14"
        viewBox="0 0 14 14"
        aria-hidden="true"
      >
        {BAR_Y.map((y, index) => {
          const active = index < level;
          return (
            <rect
              key={y}
              class="card-size-btn__bar"
              x="2"
              y={y}
              width={active ? 10 : 6.5}
              height="2.2"
              rx="1.1"
              fill="currentColor"
              opacity={active ? 1 : 0.26}
            />
          );
        })}
      </svg>
    </button>
  );
}
