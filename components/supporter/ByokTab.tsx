// Presentational BYOK (Bring Your Own OpenRouter Key) tab for SupporterModal.

import { t } from "@utils/i18n.ts";

export interface ByokTabProps {
  byoInput: string;
  activeByoKey: string | null;
  isTestingByo: boolean;
  byoTestStatus: string | null;
  onInputChange: (value: string) => void;
  onSave: () => void;
  onClear: () => void;
}

export default function ByokTab({
  byoInput,
  activeByoKey,
  isTestingByo,
  byoTestStatus,
  onInputChange,
  onSave,
  onClear,
}: ByokTabProps) {
  const i18n = t();

  return (
    <div class="space-y-4">
      <div class="p-4 bg-[var(--surface-cream-hover)] border-3 border-[var(--line-ink)] rounded-xl shadow-[3px_3px_0px_var(--line-ink)]">
        <h4 class="font-black text-sm text-[var(--soft-black)]">
          {i18n.byokTitle}
        </h4>
        <p class="text-xs text-[var(--color-text-secondary)] mt-1 leading-relaxed">
          {i18n.byokDesc}
        </p>
      </div>

      <div class="space-y-2">
        <label class="block text-xs font-bold text-[var(--soft-black)]">
          {i18n.byokLabel}
        </label>
        <input
          type="password"
          value={byoInput}
          onInput={(e) => onInputChange((e.target as HTMLInputElement).value)}
          placeholder="sk-or-v1-..."
          class="w-full min-h-[44px] px-3 py-2 text-base sm:text-xs font-mono bg-[var(--surface-white-warm)] border-2 border-[var(--line-ink)] rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
        />
      </div>

      <div class="flex gap-3">
        <button
          type="button"
          onClick={onSave}
          disabled={isTestingByo}
          class="flex-1 min-h-[44px] py-2.5 px-4 bg-[var(--soft-black)] hover:bg-[var(--accent-strong)] text-[var(--surface-white-warm)] font-black text-xs rounded-xl border-2 border-[var(--line-ink)] shadow-[3px_3px_0px_var(--line-ink)] hover:-translate-y-0.5 active:translate-y-0 transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer disabled:opacity-50"
        >
          {isTestingByo ? i18n.byokVerifying : i18n.byokSave}
        </button>
        {activeByoKey && (
          <button
            type="button"
            onClick={onClear}
            class="min-h-[44px] py-2.5 px-4 bg-[var(--surface-white-warm)] hover:bg-[var(--surface-cream-hover)] text-[var(--color-text-secondary)] font-black text-xs rounded-xl border-2 border-[var(--line-ink)] shadow-[3px_3px_0px_var(--line-ink)] hover:-translate-y-0.5 active:translate-y-0 transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer"
          >
            {i18n.byokClear}
          </button>
        )}
      </div>

      {byoTestStatus && (
        <p class="text-xs font-bold text-[var(--accent-ink)]">
          {byoTestStatus}
        </p>
      )}

      <div class="text-[11px] text-[var(--color-text-secondary)] space-y-1 pt-2">
        <p>
          🔒 <strong>Privacy:</strong> {i18n.byokPrivacy}
        </p>
      </div>
    </div>
  );
}
