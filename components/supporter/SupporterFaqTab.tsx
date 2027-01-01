// Presentational bilingual FAQ tab for SupporterModal.

export interface SupporterFaqTabProps {
  spanish: boolean;
  soloPriceLabel?: string;
  guildPriceLabel?: string;
}

export default function SupporterFaqTab({
  spanish,
  soloPriceLabel = "$49 AUD",
  guildPriceLabel = "$99 AUD",
}: SupporterFaqTabProps) {
  return (
    <div class="space-y-3 text-xs text-[var(--color-text)]">
      {spanish
        ? (
          <>
            <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
              <strong class="text-[var(--soft-black)] block mb-1">
                ¿Es una suscripción recurrente?
              </strong>
              No. Es un pago único por 1 año (365 días), sin renovación
              automática ni cobros recurrentes: Individual {soloPriceLabel}{" "}
              o Gremio {guildPriceLabel}. Cero tarjetas guardadas.
            </div>
            <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
              <strong class="text-[var(--soft-black)] block mb-1">
                ¿Pago desde fuera de Australia?
              </strong>
              Sin problema: el precio está en dólares australianos (AUD), que
              suele quedar más accesible al convertir. El banco aplica el tipo
              de cambio del día.
            </div>
            <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
              <strong class="text-[var(--soft-black)] block mb-1">
                ¿Cómo funciona en otro celular o computadora?
              </strong>
              Usa Enviar Pasaporte o escribe las cuatro palabras de la tarjeta
              en el recuadro de desbloqueo de cualquier otro dispositivo.
            </div>
            <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
              <strong class="text-[var(--soft-black)] block mb-1">
                ¿Qué incluye la mesa gratuita?
              </strong>
              Mapas locales ilimitados en el navegador, tomas de audio diarias,
              los 8 formatos de exportación y conexión gratuita para llave
              propia (BYOK). El Pase de Soporte amplía el margen diario de audio
              y abre salas colaborativas en vivo.
            </div>
            <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
              <strong class="text-[var(--soft-black)] block mb-1">
                ¿Política de reembolso?
              </strong>
              30 días sin preguntas ni trabas en hello@promapper.app.
            </div>
          </>
        )
        : (
          <>
            <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
              <strong class="text-[var(--soft-black)] block mb-1">
                Is this a recurring subscription?
              </strong>
              No. It is a single flat payment for 1 year (365 days), with no
              auto-renewal or recurring charge: Solo {soloPriceLabel} or Guild
              {" "}
              {guildPriceLabel}. No cards stored.
            </div>
            <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
              <strong class="text-[var(--soft-black)] block mb-1">
                Paying from outside Australia?
              </strong>
              Fine — the price is in Australian dollars, which lands lower than
              it reads almost everywhere else. Card issuers handle the
              conversion at their own rate.
            </div>
            <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
              <strong class="text-[var(--soft-black)] block mb-1">
                How does a pass move to another laptop or phone?
              </strong>
              Use Email Passport or enter the 4-word passkey from the card into
              the redeem box on any other browser or device.
            </div>
            <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
              <strong class="text-[var(--soft-black)] block mb-1">
                What is included on the free table?
              </strong>
              Unlimited local maps in the browser, daily audio takes, all 8
              Markdown export decks, and free BYOK key routing. The Supporter
              Pass expands daily audio allowances and unlocks full collaborative
              live rooms.
            </div>
            <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
              <strong class="text-[var(--soft-black)] block mb-1">
                Refund policy?
              </strong>
              30 days, no questions asked via hello@promapper.app.
            </div>
          </>
        )}
    </div>
  );
}
