/**
 * Tiny interactive island for vertical SEO landing pages.
 *
 * Only hydrates the demo-board loader button (plus the optional tabletop d20
 * roller toy). The rest of each `/for/*` and `/es/*` page is pure SSR HTML.
 */

import { useSignal } from "@preact/signals";
import { saveConversation } from "@core/storage/localStorage.ts";
import { DEMO_PRESETS, type DemoPresetKey } from "../utils/demoPresets.ts";
import { soundBloom, soundTick } from "@utils/sound.ts";
import { showToast } from "@utils/toast.ts";

export interface VerticalDemoCtaProps {
  demoKey: DemoPresetKey;
  lang: "en" | "es";
  label: string;
  busyLabel: string;
  emoji?: string;
  preMountModules?: readonly string[];
  showQuickD20?: boolean;
  startHref?: string;
  startLabel?: string;
  variant?: "hero" | "footer";
}

export default function VerticalDemoCta({
  demoKey,
  lang,
  label,
  busyLabel,
  emoji = "🗺️",
  preMountModules,
  showQuickD20 = false,
  startHref,
  startLabel,
  variant = "hero",
}: VerticalDemoCtaProps) {
  const isSeeding = useSignal(false);
  const quickRollResult = useSignal<number | null>(null);
  const isQuickRolling = useSignal(false);
  const isSpanish = lang === "es";

  function handleQuickRoll() {
    isQuickRolling.value = true;
    soundTick();
    setTimeout(() => {
      const roll = Math.floor(Math.random() * 20) + 1;
      quickRollResult.value = roll;
      isQuickRolling.value = false;
      if (roll === 20) soundBloom();
    }, 220);
  }

  function handleLoadDemo() {
    isSeeding.value = true;
    if (preMountModules?.length) {
      try {
        const current = JSON.parse(
          localStorage.getItem("promapper-modules-v2") || "[]",
        );
        const merged = Array.from(
          new Set([
            ...(Array.isArray(current) ? current : []),
            ...preMountModules,
          ]),
        );
        localStorage.setItem("promapper-modules-v2", JSON.stringify(merged));
      } catch {
        // best-effort
      }
    }

    const demo = DEMO_PRESETS[demoKey];
    if (saveConversation(demo)) {
      const suffix = preMountModules?.length ? "" : "&fresh=1";
      globalThis.location.href = `${
        isSpanish ? "/es" : "/"
      }?open=${demo.conversation.id}${suffix}`;
    } else {
      isSeeding.value = false;
      showToast(
        isSpanish
          ? "Almacenamiento local lleno. Limpia tableros antiguos e intenta de nuevo."
          : "Browser storage is full. Clear older boards and try again.",
        "warning",
      );
    }
  }

  if (variant === "footer") {
    return (
      <button
        type="button"
        onClick={handleLoadDemo}
        disabled={isSeeding.value}
        class="w-full sm:w-auto min-h-[44px] px-8 py-4 bg-[var(--spot-riso-pink,#ff6ac2)] text-[#1e1714] border-3 border-[#1e1714] rounded-2xl font-black text-base sm:text-lg shadow-[4px_4px_0px_#1e1714] hover:-translate-y-0.5 hover:shadow-[5px_5px_0px_#1e1714] active:translate-y-0 transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer"
      >
        {isSeeding.value ? busyLabel : label}
      </button>
    );
  }

  return (
    <>
      <div class="pt-6 flex flex-col sm:flex-row items-center justify-center gap-4">
        <button
          type="button"
          onClick={handleLoadDemo}
          disabled={isSeeding.value}
          class="w-full sm:w-auto min-h-[44px] px-6 py-3.5 bg-[var(--spot-riso-pink,#ff6ac2)] text-[#1e1714] border-3 border-[#1e1714] rounded-2xl font-black text-base shadow-[4px_4px_0px_#1e1714] hover:-translate-y-0.5 active:translate-y-0 hover:shadow-[5px_5px_0px_#1e1714] transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer flex items-center justify-center gap-2"
        >
          <span>{isSeeding.value ? "⏳" : emoji}</span>
          <span>{isSeeding.value ? busyLabel : label}</span>
        </button>
        {startHref && startLabel && (
          <a
            href={startHref}
            class="w-full sm:w-auto min-h-[44px] px-6 py-3.5 bg-[#fbf1e4] text-[#1e1714] border-3 border-[#1e1714] rounded-2xl font-black text-base shadow-[4px_4px_0px_#1e1714] hover:-translate-y-0.5 hover:shadow-[5px_5px_0px_#1e1714] active:translate-y-0 transition-[transform,box-shadow,background-color,border-color,color] flex items-center justify-center gap-2"
          >
            <span>🎙️</span>
            <span>{startLabel}</span>
          </a>
        )}
      </div>

      {showQuickD20 && (
        <div class="pt-2 flex flex-col items-center justify-center gap-2">
          <div class="inline-flex items-center gap-3 p-2 bg-[#fbf1e4] border-2 border-[#1e1714] rounded-2xl shadow-[3px_3px_0px_#1e1714] font-mono">
            <span class="text-xs font-bold uppercase tracking-wider text-[#1e1714]/70 pl-2">
              {isSpanish ? "Tira el dado:" : "Test a tactile roll:"}
            </span>
            <button
              type="button"
              onClick={handleQuickRoll}
              disabled={isQuickRolling.value}
              class={`min-h-[44px] px-4 py-2 bg-[#fffef7] border-2 border-[#1e1714] rounded-xl text-xs font-black text-[#1e1714] shadow-[2px_2px_0px_#1e1714] hover:shadow-[3px_3px_0px_#1e1714] hover:-translate-y-0.5 active:translate-y-0 cursor-pointer transition-[transform,box-shadow,background-color,border-color,color] flex items-center gap-1.5 ${
                isQuickRolling.value ? "animate-spin" : ""
              }`}
            >
              <span>🎲</span>
              <span>{isSpanish ? "Tira un d20" : "Roll d20"}</span>
            </button>
            {quickRollResult.value !== null && (
              <span
                class={`px-2.5 py-1 rounded-lg text-xs font-black border border-[#1e1714] transition-transform animate-bounce ${
                  quickRollResult.value === 20
                    ? "bg-[var(--spot-fluro-yellow,#FFE600)] text-[#1e1714] font-black shadow-[2px_2px_0px_#1e1714]"
                    : quickRollResult.value === 1
                    ? "bg-[#fbf1e4] text-[#1e1714] shadow-[2px_2px_0px_#1e1714]"
                    : "bg-[#fffef7] text-[#1e1714]"
                }`}
              >
                {quickRollResult.value === 20
                  ? "Nat 20! ✨"
                  : quickRollResult.value === 1
                  ? "Nat 1! 💥"
                  : `d20 = ${quickRollResult.value}`}
              </span>
            )}
          </div>
        </div>
      )}
    </>
  );
}
