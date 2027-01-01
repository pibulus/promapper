/**
 * ProMapper i18n & Translation Dictionary
 *
 * Lightweight, 80/20 localization for English and Mexican Spanish.
 * Follows the same pattern as QRBuddy (utils/i18n.ts) and TalkType ($lib/i18n.js).
 */

export type Locale = "en" | "es";

let ssrLocale: Locale = "en";

/**
 * Set the active locale during synchronous SSR rendering so components calling
 * getLocale() / isSpanish() / t() on the server match the requested route (/es*).
 */
export function setSsrLocale(locale: Locale): void {
  ssrLocale = locale;
}

export function getLocale(): Locale {
  if (typeof window !== "undefined") {
    const pathname = window.location?.pathname || "";
    if (pathname === "/es" || pathname.startsWith("/es/")) return "es";
    if (
      typeof document !== "undefined" &&
      document.documentElement?.lang === "es"
    ) {
      return "es";
    }
    return "en";
  }
  return ssrLocale;
}

export function isSpanish(): boolean {
  return getLocale() === "es";
}

export const TRANSLATIONS = {
  en: {
    // Hero & Landing
    heroLines: ["See what you’re", "really saying"],
    heroDesc: "Drop in a thought, a meeting, a scene, or a whole court case.",
    heroCaption:
      "A friendly project map you can keep adding to, share around, and turn into documents.",
    dropPrompt:
      "Or paste notes, a transcript, a whole rant. Files drop in too.",
    addFile: "file",
    lastUpload: "Last:",

    // The porch's second screen — one finished board, laid out
    porchCue: "What it makes",
    tableKicker: "Sample board · The Halloran Situation",
    tableTitle: "One rambling take, laid out",
    tableLede:
      "A sheriff's third callout this week: a biting, a sinkhole, and bloodwork that came back better than clean.",
    tableTranscriptNote: "Who said what, the way they said it.",
    tableActionsNote:
      "The actions, with who and when. Say it's done in a later take and it ticks itself off.",
    tableMapNote: "The threads, and how they tangle.",
    tableLoopAdd: "Next week's take folds into the same map.",
    tableLoopInvite: "A live room puts everyone on one board.",
    tableLoopExport:
      "Out the other side: meeting notes, a plan, a deck, even a haiku.",
    tableOpen: "Open the whole board",
    tableBack: "Back to the mic",
    tableMapLabel:
      "Map of seven threads around Marge Halloran: the biting, the sinkhole, bloodwork, the alpacas, Cormac's curse theory and Terry's ticket stand.",

    // Primary action button states
    btnStartRecording: "Start recording",
    btnStopAndMap: "Stop & Map",
    btnMapIt: "Map it",
    btnMapAudio: "Map audio",
    btnTryAgain: "Try that again",
    btnCancel: "Cancel",

    // Live Streaming
    listeningLive: "Listening live…",
    listening: "Listening…",
    livePill: "Live text",
    livePrompt: "Speak freely — your words will stream in here live.",
    timeWarning: "coming up on the session limit — wrap it up soon.",
    sourceMic: "Mic only",
    sourceMicAndComputer: "Mic + Computer",
    sourceMicAndComputerTip:
      "Record both your voice and computer/call audio (pick your call tab or Entire Screen and switch Share audio on)",
    sourceMicTip: "Record your microphone",
    systemAudioPill: "Mic + Computer",
    systemAudioEnded: "Computer audio stopped — still recording your mic.",
    speakersLabel: "Speakers",
    speakersAria: "Number of speakers",
    speakersAuto: "Auto",
    speakersAutoTip: "Detect speakers automatically",
    speakersSoloTip: "1 speaker — clean transcript without speaker splits",
    speakersMultiTip: (n: string) =>
      `Expect ${n} speakers — tunes speaker separation`,
    speakersSoloBadge: "Solo",
    speakersUnit: "speakers",
    porchTabNew: "New map",
    porchTabHistory: "Saved maps",

    // Toasts & Feedback
    micError:
      "Could not access microphone. Please grant permission and try again.",
    recoveredFirstTake:
      "A recording from last time never made it into a map — it's still here. “Try that again” maps it.",
    recoveredAddedTake: (title: string) =>
      title
        ? `A take for “${title}” got cut short last time — it's waiting in that map.`
        : "A take got cut short last time — it's waiting in its map.",
    recoveredLetGo: "Let it go",
    recoveredTakeName: "Recovered take",
    micBlocked: (app: string | null) =>
      app
        ? `${app}'s built-in browser keeps the mic locked — its ••• menu opens this page in Safari or Chrome.`
        : "This browser can't reach a microphone — Safari or Chrome can.",
    cancelledToast: "Recording cancelled",
    noSpeechWarning:
      "Didn't catch that — no clear speech detected. Check your mic and give it another go.",
    noAudioWarning: "Didn't catch that — no audio recorded.",
    mappedSuccess: (items: number, topics: number) =>
      `Mapped! Found ${items} action items, ${topics} topics`,
    processFailed: "That didn't go through — give it another go.",

    // Header & Footer Chrome
    tabletopLink: "Tabletop campaigns",
    madeBy: "Made by Pablo • Melbourne • Anti-scale software with personality.",
    history: "History",
    voice: "Voice",
    settings: "Settings",

    // Supporter Modal
    supporterBadge: "Supporter Pass ✨",
    supporterTitle: "ProMapper Passport",
    supporterSubtitle: "One code · zero tracking · high craft",
    tabPass: "💜 Passport ($49 AUD)",
    tabByok: "🔑 Bring Your Own Key",
    tabFaq: "✦ FAQ",
    pass1Year: "1-Year Pass",
    supporterPrice: "$49 AUD",
    supporterTerm: "per year · no auto-renew",
    supporterPitch:
      "Unlocks extended audio limits, collaborative live rooms, and keeps ProMapper independent & ad-free.",
    ctaSquare: "Support ProMapper — $49 AUD",
    ctaSquareBusy: "Opening Square Checkout...",
    haveCode: "Restore an existing Passport",
    redeemBtn: "Redeem",
    activePassBanner: "✓ Passport Active",
    copyToken: "Copy Passkey",
    lifetimePass: "Lifetime pass active",
    validUntil: (dateStr: string) => `Valid until ${dateStr}`,
    extendPass: (price: string) => `Extend Supporter Pass (${price})`,
    featTakes: "Unlimited Audio Takes",
    featTakesDesc: "(no daily recording cap)",
    featRooms: "Live Collab Rooms",
    featRoomsDesc: "(PartyKit multiplayer + WebRTC voice relay)",
    featDecks: "All 8 Export Decks",
    featDecksDesc: "(Plan, Research, Haiku, Unasked, Custom)",
    featAsk: "Ask Panel Deep Queries",
    featAskDesc: "(unlimited conversational Q&A)",
    featShare: "Hosted Share Links (30-day snapshots)",
    squareNotice:
      "Card payment via Square · Zero subscriptions · No auto-renew",
    codePlaceholder: "4-word passkey, token, or master code",
    byokTitle: "Bring Your Own OpenRouter Key",
    byokDesc:
      "If you already have an OpenRouter or Gemini key, plug it here. ProMapper will route all transcription and analysis calls directly through your key.",
    byokLabel: "OpenRouter API Key:",
    byokSave: "Save Key",
    byokClear: "Clear",
    byokVerifying: "Verifying...",
    byokRemoved: "Key removed.",
    byokPrivacy:
      "Your key stays in your browser cookie (`pm_byok`). It is never stored in any database or logged on our servers.",
    pdfWarning: "PDFs can't come in yet — audio or text files for now.",
    unsupportedFile:
      "That file type isn't supported yet — audio or text files for now.",
    noSpeechInFile:
      "Didn't catch that — no clear speech detected in the audio file. Give another file a go.",
  },
  es: {
    // Hero & Landing
    heroLines: ["Dale forma a", "lo que dices"],
    heroDesc: "Pega un texto, graba una junta o suelta una idea.",
    heroCaption:
      "Un mapa claro para tus proyectos: agrégale ideas, compártelo y saca tus documentos sin rollos.",
    dropPrompt:
      "O pega notas, una transcripción, un rollo largo. También acepta archivos.",
    addFile: "archivo",
    lastUpload: "Último:",

    // La segunda pantalla del porche — un tablero terminado, bien acomodado
    porchCue: "Lo que arma",
    tableKicker: "Tablero de ejemplo · The Halloran Situation",
    tableTitle: "Una plática enredada, bien acomodada",
    tableLede:
      "La tercera llamada de la semana para un sheriff de pueblo: una mordida, un socavón y unos análisis de sangre que salieron demasiado bien.",
    tableTranscriptNote: "Quién dijo qué, tal cual lo dijo.",
    tableActionsNote:
      "Los pendientes, con quién y para cuándo. Si en otra grabación se dice que ya quedó, se palomea solo.",
    tableMapNote: "Los hilos, y cómo se enredan.",
    tableLoopAdd: "La grabación de la próxima semana se suma al mismo mapa.",
    tableLoopInvite: "Una sala en vivo pone a todos en el mismo tablero.",
    tableLoopExport:
      "Y de ahí sale lo que haga falta: minuta, plan, presentación, hasta un haiku.",
    tableOpen: "Abrir el tablero completo",
    tableBack: "Volver al micrófono",
    tableMapLabel:
      "Mapa de siete hilos alrededor de Marge Halloran: la mordida, el socavón, los análisis, las alpacas, la maldición según Cormac y los boletos de Terry.",

    // Primary action button states
    btnStartRecording: "Empieza a grabar",
    btnStopAndMap: "Para y mapea",
    btnMapIt: "Mapea",
    btnMapAudio: "Mapea el audio",
    btnTryAgain: "Inténtalo otra vez",
    btnCancel: "Cancelar",

    // Live Streaming
    listeningLive: "Escuchando en vivo…",
    listening: "Escuchando…",
    livePill: "En vivo",
    livePrompt: "Habla directo, el texto sale aquí en tiempo real.",
    timeWarning: "Cerca del límite de la toma — ve cerrando la idea.",
    sourceMic: "Solo mic",
    sourceMicAndComputer: "Mic + Compu",
    sourceMicAndComputerTip:
      "Graba tu voz y el audio de la compu o llamada (elige la pestaña o Pantalla completa con Compartir audio activo)",
    sourceMicTip: "Graba solo tu micrófono",
    systemAudioPill: "Mic + Compu",
    systemAudioEnded: "Se cortó el audio de la compu — seguimos con tu mic.",
    speakersLabel: "Voces",
    speakersAria: "Número de personas hablando",
    speakersAuto: "Auto",
    speakersAutoTip: "Detectar voces automáticamente",
    speakersSoloTip: "1 persona — transcripción limpia sin separar voces",
    speakersMultiTip: (n: string) =>
      `Esperar ${n} voces — afina la separación de hablantes`,
    speakersSoloBadge: "Solo",
    speakersUnit: "voces",
    porchTabNew: "Nuevo mapa",
    porchTabHistory: "Mapas guardados",

    // Toasts & Feedback
    micError:
      "No se conectó el mic. Dale permiso en tu navegador e inténtalo otra vez.",
    recoveredFirstTake:
      "Una grabación de la última vez no llegó a un mapa — sigue aquí. «Inténtalo otra vez» la mapea.",
    recoveredAddedTake: (title: string) =>
      title
        ? `Una toma de “${title}” se cortó la última vez — espera en ese mapa.`
        : "Una toma se cortó la última vez — espera en su mapa.",
    recoveredLetGo: "Déjala ir",
    recoveredTakeName: "Toma recuperada",
    micBlocked: (app: string | null) =>
      app
        ? `El navegador de ${app} bloquea el mic — desde su menú ••• abre esta página en Safari o Chrome.`
        : "Este navegador no tiene acceso al mic — Safari o Chrome sí.",
    cancelledToast: "Grabación cancelada.",
    noSpeechWarning:
      "No se escuchó nada claro. Checa tu mic e inténtalo otra vez.",
    noAudioWarning: "No se grabó audio. Inténtalo otra vez.",
    mappedSuccess: (items: number, topics: number) =>
      `¡Listo el mapa! ${items} tareas y ${topics} temas`,
    processFailed: "Hubo un error al procesar, inténtalo otra vez.",

    // Header & Footer Chrome
    tabletopLink: "Partidas de rol",
    madeBy:
      "Hecho por Pablo • Mexicano-Australiano • Software anti-escala con personalidad.",
    history: "Historial",
    voice: "Voz",
    settings: "Ajustes",

    // Supporter Modal
    supporterBadge: "Pase de Soporte ✨",
    supporterTitle: "Pasaporte ProMapper",
    supporterSubtitle: "Sin cuentas obligatorias · Cero rastreo · Hecho a mano",
    tabPass: "💜 Pasaporte ($49 AUD)",
    tabByok: "🔑 Pon tu propia API key (BYOK)",
    tabFaq: "✦ Preguntas",
    pass1Year: "Pase de 1 Año",
    supporterPrice: "$49 AUD",
    supporterTerm: "un solo pago al año · sin cobros automáticos",
    supporterPitch:
      "Desbloquea grabaciones más largas, salas en vivo para colaborar en equipo, y ayuda a mantener ProMapper independiente y sin anuncios.",
    ctaSquare: "Apoya a ProMapper — $49 AUD",
    ctaSquareBusy: "Abriendo Square...",
    haveCode: "Restaurar un Pasaporte existente",
    redeemBtn: "Desbloquear",
    activePassBanner: "✓ Pasaporte Activo",
    copyToken: "Copiar clave",
    lifetimePass: "Pase vitalicio activo",
    validUntil: (dateStr: string) => `Válido hasta el ${dateStr}`,
    extendPass: (price: string) => `Extender pase de soporte (${price})`,
    featTakes: "Tomas de audio ilimitadas",
    featTakesDesc: "(sin límite diario de grabación)",
    featRooms: "Salas en vivo colaborativas",
    featRoomsDesc: "(salas en equipo + voz en vivo)",
    featDecks: "Los 8 formatos de exportación",
    featDecksDesc: "(Plan, Investigación, Haiku, Preguntas, Personalizado)",
    featAsk: "Consultas ilimitadas al panel de preguntas",
    featAskDesc: "(pregúntale lo que quieras a tus notas)",
    featShare: "Enlaces alojados para compartir (30 días)",
    squareNotice:
      "Pago con tarjeta vía Square · Cero suscripciones · Sin cobros automáticos",
    codePlaceholder: "Pega tu pase o código aquí",
    byokTitle: "Pon tu propia API key de OpenRouter",
    byokDesc:
      "Si ya tienes una llave de OpenRouter o Gemini, conéctala aquí. ProMapper procesará la transcripción y el análisis directo con tu cuenta.",
    byokLabel: "API Key de OpenRouter:",
    byokSave: "Guardar llave",
    byokClear: "Quitar",
    byokVerifying: "Verificando...",
    byokRemoved: "Llave eliminada.",
    byokPrivacy:
      "Tu llave se queda en tu navegador (`pm_byok`). Nunca se guarda en bases de datos ni se registra en servidores.",
    pdfWarning: "Por ahora no entran PDFs — solo audio o archivos de texto.",
    unsupportedFile:
      "Ese formato no es compatible — por ahora solo audio o texto.",
    noSpeechInFile:
      "No se escuchó nada claro en el archivo. Intenta con otro audio.",
  },
} as const;

export function t(locale?: Locale) {
  const loc = locale || getLocale();
  return TRANSLATIONS[loc] || TRANSLATIONS.en;
}
