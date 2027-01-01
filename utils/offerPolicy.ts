/**
 * Canonical offer & limit policy (Jan 2027 launch audit #10, #11, #18).
 *
 * One source for EN/ES structured offers, vertical landing offers, and the
 * tests/docs mirror. Keep this honest to the code:
 *   - Cloud audio is metered in BYTES per UTC calendar day
 *     (`AUDIO_BYTES_PER_DAY` / `SUPPORTER_AUDIO_BYTES_PER_DAY`, both default 0
 *     = disabled; Guild is 4× Solo when configured; lifetime and BYOK exempt).
 *   - Exhaustion returns `429 { use_local_whisper: true }` so the client
 *     overflows to On-Device Whisper instead of blocking the take.
 *   - Hosted share snapshots last up to 30 days; compressed URL copies are
 *     self-contained and do not expire; local-only fallbacks stay in-browser.
 *   - Recording ceilings: first (homepage) take 60 min free / 75 min with a
 *     pass; Add-take append recorder 60 min free / 4 h with rolling 15-minute
 *     checkpoints for passes/BYOK.
 */

export type OfferLang = "en" | "es";

export interface StructuredOffer {
  name: string;
  price: string;
  priceCurrency: string;
  description: string;
}

export const OFFER_POLICY = {
  cloudAudio: {
    unit: "bytes per UTC calendar day",
    freeEnv: "AUDIO_BYTES_PER_DAY",
    supporterEnv: "SUPPORTER_AUDIO_BYTES_PER_DAY",
    defaultDisabled: true,
    guildMultiplier: 4,
    lifetimeExempt: true,
    byokExempt: true,
    overflow: "429 use_local_whisper -> On-Device Whisper",
  },
  recording: {
    firstTakeFreeMinutes: 60,
    firstTakeProMinutes: 75,
    appendFreeMinutes: 60,
    appendProHours: 4,
    appendRotationMinutes: 15,
    longRecordingWhere: "Add-take recorder on an open map",
  },
  share: {
    hostedMaxDays: 30,
    publicUrlExpires: false,
    localOnlyScope: "this browser only",
  },
} as const;

export const RECORDING_MODE_NOTE: Record<OfferLang, string> = {
  en:
    "The first take records up to 60 minutes (75 minutes with a pass). 4-hour marathon takes with rolling 15-minute checkpoints live in the Add-take recorder on an open map.",
  es:
    "La primera toma graba hasta 60 minutos (75 minutos con un pase). Las tomas maratónicas de 4 horas con puntos de control cada 15 minutos viven en el grabador de tomas nuevas de un mapa abierto.",
};

const DESCRIPTIONS: Record<OfferLang, {
  free: string;
  solo: string;
  guild: string;
}> = {
  en: {
    free:
      "Unlimited local text maps, 8 Markdown export formats, first take up to 60 minutes, and free BYOK key routing; cloud audio runs on a daily fair-use byte allowance with On-Device Whisper overflow",
    solo:
      "1 seat; daily fair-use cloud audio allowance with On-Device Whisper overflow, full collaborative live rooms with voice chat, and share links (hosted snapshots last up to 30 days; self-contained URL copies do not expire); 75-minute first take and 4-hour marathon takes with rolling 15-minute checkpoints in the Add-take recorder — no auto-renewal",
    guild:
      "Up to 5 seats; 4× the Solo daily cloud audio allowance with On-Device Whisper overflow, 4-hour marathon takes with rolling 15-minute checkpoints in the Add-take recorder, and full collaborative live rooms; share links host snapshots up to 30 days and self-contained URL copies do not expire — no auto-renewal",
  },
  es: {
    free:
      "Mapas locales de texto ilimitados, 8 formatos de exportación en Markdown, primera toma de hasta 60 minutos y soporte gratuito para tu propia llave (BYOK); el audio en la nube corre con una cuota diaria de bytes de uso razonable y desborda a Whisper local",
    solo:
      "1 lugar; cuota diaria de audio en la nube de uso razonable con desborde a Whisper local, salas colaborativas en vivo con voz y enlaces para compartir (las copias alojadas duran hasta 30 días; los enlaces con copia autocontenida no caducan); primera toma de 75 minutos y tomas maratónicas de 4 horas con puntos de control cada 15 minutos en el grabador de tomas nuevas — sin cobros automáticos",
    guild:
      "Hasta 5 lugares; 4× la cuota diaria de audio en la nube del pase Individual con desborde a Whisper local, tomas maratónicas de 4 horas con puntos de control cada 15 minutos en el grabador de tomas nuevas y salas colaborativas en vivo; los enlaces alojados duran hasta 30 días y las copias autocontenidas no caducan — sin cobros automáticos",
  },
};

/** Default homepage/vertical structured offers, identical shape in EN and ES. */
export function getStructuredOffers(lang: OfferLang): StructuredOffer[] {
  const d = DESCRIPTIONS[lang];
  const names = lang === "es"
    ? {
      free: "Tablero Gratuito",
      solo: "Pase Individual ProMapper (1 Año)",
      guild: "Pase de Gremio, Laboratorio y Práctica (1 Año)",
    }
    : {
      free: "Free Workshop Table",
      solo: "ProMapper 1-Year Solo Pass",
      guild: "ProMapper 1-Year Guild, Lab & Practice Pass",
    };
  return [
    {
      name: names.free,
      price: "0",
      priceCurrency: "AUD",
      description: d.free,
    },
    {
      name: names.solo,
      price: "49",
      priceCurrency: "AUD",
      description: d.solo,
    },
    {
      name: names.guild,
      price: "99",
      priceCurrency: "AUD",
      description: d.guild,
    },
  ];
}

/** Vertical (D&D tabletop) offers — same policy copy, verticalized names. */
export function getTabletopOffers(lang: OfferLang): StructuredOffer[] {
  const d = DESCRIPTIONS[lang];
  const names = lang === "es"
    ? {
      free: "Estudio Gratuito para Campañas de Rol",
      solo: "Pase Individual ProMapper (1 Año)",
      guild: "Pase de Gremio y Mesa de Rol (1 Año)",
    }
    : {
      free: "Free Tabletop Campaign Studio",
      solo: "ProMapper 1-Year Solo Pass",
      guild: "ProMapper 1-Year Guild & Party Pass",
    };
  return [
    {
      name: names.free,
      price: "0",
      priceCurrency: "AUD",
      description: d.free,
    },
    {
      name: names.solo,
      price: "49",
      priceCurrency: "AUD",
      description: d.solo,
    },
    {
      name: names.guild,
      price: "99",
      priceCurrency: "AUD",
      description: d.guild,
    },
  ];
}
