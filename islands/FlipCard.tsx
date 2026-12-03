/**
 * FlipCard — a reusable dashboard-card shell that flips front <-> back in 3D.
 *
 * Wrap any dashboard component's content as the `front`; pass `back` content for
 * the flip side (utility, stats, settings — whatever fits that card). A small
 * corner button (and the back's own "flip back" button) toggle the rotation.
 *
 * Layout & motion notes:
 * - The 3D context (`perspective`) lives OUTSIDE `.dashboard-card` (which has
 *   `overflow: hidden`), so each face is its own `.dashboard-card`.
 * - `.is-flipping` tracks the active rotation window: while flipping, BOTH
 *   faces stay `visibility: visible` so GPU `backface-visibility: hidden` owns
 *   the exact mathematical 90° crossover (zero blank-card gap, clean mid-flip
 *   reversals). At rest (`:not(.is-flipping)`), the inactive face switches to
 *   `visibility: hidden` for WebKit drag/FLIP safety and GPU memory hygiene.
 * - On mobile (`< 768px`), smoothly interpolates container height between
 *   unequal front/back faces instead of snapping flow height at `t = 0ms`.
 *
 * Island (not a component) because it owns flip state + browser interaction.
 */

import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { useSignal } from "@preact/signals";
import { hapticTap } from "@utils/haptics.ts";
import { soundToggle } from "@utils/sound.ts";

const FLIP_DURATION_MS = 560;

interface FlipCardHideAction {
  onHide: () => void;
  label: string;
}

interface FlipCardProps {
  /** Front face content (typically an existing dashboard card's inner markup). */
  front: ComponentChildren;
  /** Back face content. */
  back: ComponentChildren;
  /** Accessible label for the flip control (e.g. "Action Items options"). */
  label?: string;
  /** Optional visible pill label on the flip button (e.g. { front: "Canvas", back: "Map" }). */
  pillLabel?: { front: string; back: string };
  /** Optional custom FA icon class on the flip button (works for both icon-only and pill buttons). */
  pillIcon?: { front: string; back: string };
  /** Optional custom tooltip copy for front/back states. */
  tipLabel?: { front: string; back: string };
  /** Optional hide action rendered as the rightmost corner control so [×] stays
   * consistently outside Flip on optional flipping modules (Sound, Notes+Takes). */
  hideAction?: FlipCardHideAction;
  /** Optional face-specific hide action when flipped (defaults to hideAction). */
  backHideAction?: FlipCardHideAction;
  /** Notified after every flip — lets a parent lazy-mount a heavy back face
   * or clear its own "news" state. */
  onFlip?: (flipped: boolean) => void;
  /** News dot on the FRONT face's flip button ("the back has something new"). */
  frontBadge?: boolean;
  /** News dot on the BACK face's flip button ("the front moved on"). */
  backBadge?: boolean;
  /** Optional inline size cycler rendered immediately left of Flip in the corner. */
  sizeControl?: ComponentChildren;
  /** Bumped externally to return a flipped card cleanly to its front face. */
  forceFrontNonce?: number;
}

export default function FlipCard(
  {
    front,
    back,
    label,
    pillLabel,
    pillIcon,
    tipLabel,
    hideAction,
    backHideAction,
    onFlip,
    frontBadge,
    backBadge,
    sizeControl,
    forceFrontNonce,
  }: FlipCardProps,
) {
  const flipped = useSignal(false);
  const flipping = useSignal(false);
  const perspectiveRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const frontRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLDivElement>(null);
  const flipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function endFlipPhase() {
    if (flipTimerRef.current !== null) {
      clearTimeout(flipTimerRef.current);
      flipTimerRef.current = null;
    }
    const pEl = perspectiveRef.current;
    if (pEl) {
      pEl.style.height = "";
      pEl.style.transition = "";
    }
    flipping.value = false;
  }

  function startFlipPhase(nextFlipped: boolean) {
    const reduced = typeof matchMedia !== "undefined" &&
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      endFlipPhase();
      return;
    }

    if (flipTimerRef.current !== null) {
      clearTimeout(flipTimerRef.current);
      flipTimerRef.current = null;
    }

    // Mobile (< 768px): smoothly interpolate height between front & back so
    // cards below never snap abruptly at t = 0ms.
    const pEl = perspectiveRef.current;
    const isMobile = typeof matchMedia !== "undefined" &&
      matchMedia("(max-width: 767px)").matches;
    if (pEl && isMobile) {
      const fromH = Math.round(pEl.getBoundingClientRect().height);
      const incomingEl = nextFlipped ? backRef.current : frontRef.current;
      const cardChild = incomingEl?.firstElementChild as HTMLElement | null;
      let toH = fromH;
      if (incomingEl && cardChild) {
        const prevFaceH = incomingEl.style.height;
        const prevFacePos = incomingEl.style.position;
        const prevCardH = cardChild.style.height;
        incomingEl.style.position = "relative";
        incomingEl.style.height = "auto";
        cardChild.style.height = "auto";
        toH = Math.max(
          120,
          Math.round(incomingEl.getBoundingClientRect().height),
        );
        incomingEl.style.position = prevFacePos;
        incomingEl.style.height = prevFaceH;
        cardChild.style.height = prevCardH;
      }
      if (fromH > 0 && Math.abs(toH - fromH) > 2) {
        pEl.style.transition = "none";
        pEl.style.height = `${fromH}px`;
        void pEl.offsetHeight;
        pEl.style.transition = "height 440ms cubic-bezier(0.22, 1, 0.36, 1)";
        pEl.style.height = `${toH}px`;
      }
    }

    // Re-trigger the CSS lift/corner-dip keyframe cleanly even on mid-flip double-click.
    if (flipping.value && pEl) {
      pEl.classList.remove("is-flipping");
      void pEl.offsetWidth;
      pEl.classList.add("is-flipping");
    }
    flipping.value = true;
    flipTimerRef.current = setTimeout(endFlipPhase, FLIP_DURATION_MS + 100);
  }

  useEffect(() => {
    return () => {
      if (flipTimerRef.current !== null) {
        clearTimeout(flipTimerRef.current);
        flipTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (forceFrontNonce && flipped.value) {
      startFlipPhase(false);
      flipped.value = false;
      onFlip?.(false);
    }
  }, [forceFrontNonce]);

  function toggle() {
    const next = !flipped.value;
    startFlipPhase(next);
    flipped.value = next;
    hapticTap();
    soundToggle(next);
    onFlip?.(next);
  }

  const currentPillText = pillLabel
    ? (flipped.value ? pillLabel.back : pillLabel.front)
    : null;
  const currentIcon = pillIcon
    ? (flipped.value ? pillIcon.back : pillIcon.front)
    : (flipped.value ? "fa-rotate-left" : "fa-rotate");
  const currentTip = tipLabel
    ? (flipped.value ? tipLabel.back : tipLabel.front)
    : (flipped.value ? "Flip back" : (label || "Flip card"));
  const activeHide = flipped.value
    ? (backHideAction ?? hideAction)
    : hideAction;

  return (
    <div
      ref={perspectiveRef}
      class={`w-full flip-card-perspective${pillLabel ? " has-flip-pill" : ""}${
        activeHide ? " has-flip-hide" : ""
      }${sizeControl ? " has-flip-size" : ""}${
        flipping.value ? " is-flipping" : ""
      }`}
    >
      <div
        ref={innerRef}
        class={`flip-card-inner${flipped.value ? " is-flipped" : ""}`}
        onTransitionEnd={(e) => {
          if (e.target === innerRef.current && e.propertyName === "transform") {
            endFlipPhase();
          }
        }}
      >
        {
          /* FRONT — `inert` (not aria-hidden) on the hidden face: it removes the
            face from the a11y tree AND blocks focus, so a focused flip button
            can't be left inside an aria-hidden ancestor (invalid). */
        }
        <div
          ref={frontRef}
          class="flip-card-face flip-card-front"
          // @ts-ignore inert is valid HTML; Preact's types lag.
          inert={flipped.value ? true : undefined}
        >
          {front}
        </div>

        {/* BACK */}
        <div
          ref={backRef}
          class="flip-card-face flip-card-back"
          // @ts-ignore inert is valid HTML; Preact's types lag.
          inert={flipped.value ? undefined : true}
        >
          {back}
        </div>
      </div>

      {
        /* Corner controls live OUTSIDE the rotating plane so glyphs never
          mirror mid-turn — only the card flips, the controls stay upright.
          When an optional module is hideable, [×] sits rightmost just like
          every non-flipping module card. */
      }
      <div class="flip-card-corner">
        {sizeControl}
        <button
          type="button"
          onClick={toggle}
          class={`flip-card-btn${pillLabel ? " flip-card-btn--pill" : ""}${
            flipped.value ? " is-flipped" : ""
          }`}
          data-tip={currentTip}
          data-tip-align="right"
          aria-pressed={flipped.value}
          aria-label={flipped.value
            ? (currentPillText ? `Switch to ${currentPillText}` : currentTip)
            : (currentPillText
              ? `Switch to ${currentPillText}`
              : (tipLabel
                ? tipLabel.front
                : (label ? `${label} — flip` : "Flip card")))}
        >
          <i
            class={`fa ${currentIcon} flip-card-btn__icon`}
            aria-hidden="true"
          >
          </i>
          {currentPillText && <span>{currentPillText}</span>}
          {(flipped.value ? backBadge : frontBadge) && (
            <span class="flip-card-btn__dot" aria-hidden="true"></span>
          )}
        </button>

        {activeHide && (
          <button
            type="button"
            onClick={activeHide.onHide}
            class="flip-card-hide-btn"
            data-tip="Hide card"
            data-tip-align="right"
            aria-label={activeHide.label}
          >
            <i class="fa fa-xmark" aria-hidden="true"></i>
          </button>
        )}
      </div>
    </div>
  );
}
