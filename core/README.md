# ProMapper Core

Framework-agnostic AI orchestration for turning conversation text or audio into
structured data.

## Responsibilities

- Build transcripts from audio inputs.
- Extract action items and assignees.
- Detect action item status changes from follow-up context.
- Extract emoji topic nodes and relationship edges.
- Generate summaries, titles, and markdown exports.

Provider-specific SDK details stay behind the `AIService` interface.

## Ownership Boundaries

ProMapper is layered so each directory has one job. A future editor (human or
LLM) can reason about a change by knowing which layer it belongs in. The rule of
thumb: imports point _downward_ (UI → state → core), never upward.

| Layer         | May import                         | Must NOT import                          | Runs where       |
| ------------- | ---------------------------------- | ---------------------------------------- | ---------------- |
| `core/`       | other `core/`, std types           | Preact, Fresh, browser APIs, `services/` | anywhere (pure)  |
| `services/`   | `core/`, Deno/server APIs          | Preact, `islands/`, `components/`        | server only      |
| `signals/`    | `core/` types, `@preact/signals`   | `services/`, server-only APIs            | browser state    |
| `islands/`    | `signals/`, `components/`, `core/` | `services/` directly (call routes)       | hydration roots  |
| `components/` | `core/` types, `signals/` (read)   | `islands/` (except SSR page layouts\*)   | pure render      |
| `routes/`     | anything (entry points)            | —                                        | server + hydrate |

Notes:

- `core/` is the framework-agnostic brain. It has zero Preact/Fresh/browser
  imports so it stays portable and unit-testable. All AI provider specifics hide
  behind the `AIService` interface in `core/ai/types.ts`.
- `services/` is server-only (env vars, provider keys, audio upload). Islands
  never import it; they call API routes, which keeps keys off the client.
- `islands/` are the only hydration roots. A presentational file that needs
  state or browser APIs should still live in `components/` when it is always
  rendered _inside_ an island (Preact hydrates the whole island subtree).
- `components/` normally never imports from `islands/`. **Fresh SSR layout
  exception (\*):** server-rendered page shells such as
  `components/VerticalLandingPage.tsx` stay in `components/` so static SEO copy
  ships with zero client JS, while embedding a tiny leaf island
  (`islands/VerticalDemoCta.tsx`) to hydrate only the interactive CTA.

## Structure

```text
/core/
├── ai/
│   ├── types.ts                # Provider-neutral AIService and audio types
│   ├── prompts.ts              # Prompt builders & topic-map lenses
│   ├── helpers.ts              # Shared JSON/speaker parsing & error helpers
│   ├── openrouter.ts           # OpenRouter chat/audio implementation
│   ├── geminiFallback.ts       # Direct-Gemini backup on OpenRouter quota exhaustion
│   └── ask.ts                  # Conversation Q&A prompt/context builder
├── export/
│   └── exportContext.ts        # Shared export context assembly
├── types/
│   ├── action-item.ts
│   ├── conversation.ts
│   ├── conversation-data.ts
│   ├── edge.ts
│   ├── index.ts
│   ├── node.ts
│   └── transcript.ts
├── orchestration/
│   ├── conversation-flow.ts    # Main Audio/Text -> Data flow
│   ├── parallel-analysis.ts    # Parallel topics/actions/status/summary
│   ├── append-merge.ts         # Merge appended results + AI self-checkoff
│   ├── append-reconcile.ts     # Reconcile appends against in-flight edits
│   ├── append-receipt.ts       # Append provenance receipts
│   ├── conversation-ops.ts     # Pure topic/edge/action/speaker mutations
│   └── live-analysis-policy.ts # Live round cadence & threshold rules
├── realtime/
│   ├── shareProtocol.ts        # Sanitized share-room contract
│   ├── shareStore.ts           # Memory/Supabase share-store adapters
│   ├── whiteboardScene.ts      # CRDT-friendly Canvas2D sketch scene helpers
│   └── whiteboardState.ts      # Sketch scene equality & version helpers
├── storage/
│   ├── idb.ts                  # Shared IndexedDB lifecycle, tx & cursor plumbing
│   ├── localStorage.ts         # Local conversation store & autosave
│   ├── backup.ts               # Backup export/import parsing & merge
│   ├── shareService.ts         # URL-compressed & server share helpers
│   ├── recordingsDB.ts         # IndexedDB audio take storage & eviction
│   ├── magpieFilesDB.ts        # IndexedDB file attachment store (Magpie)
│   ├── takeJournal.ts          # Chunk-by-chunk recording crash-recovery journal
│   ├── liveSegmentJournal.ts   # IndexedDB journal for live audio segments
│   ├── exportSnapshots.ts      # Saved export snapshot storage
│   └── dates.ts                # Date formatting helpers
└── theme/                      # OKLCH solver, named themes, speaker colors
```

## Provider Setup

OpenRouter is the primary provider:

```typescript
import { createOpenRouterService } from "./ai/openrouter.ts";

const aiService = createOpenRouterService({
  apiKey: openRouterApiKey,
  model: "~google/gemini-flash-latest",
});
```

When `GEMINI_API_KEY` is set on the house key (`allowHouseFallback: true`),
`core/ai/geminiFallback.ts` acts as a narrow backup provider if OpenRouter hits
a `402`/`429` balance or quota failure. (The old standalone `core/ai/gemini.ts`
provider and `@google/generative-ai` dependency were removed in June 2026.)

The Fresh server uses `services/ai.ts` to select and cache the service from
environment variables.

## Processing Text

```typescript
import { processText } from "./orchestration/conversation-flow.ts";

const result = await processText(
  aiService,
  text,
  conversationId,
  speakers,
  existingActionItems,
  existingNodes,
);
```

## Processing Audio

Server routes build an inline base64 `OpenRouterAudioPart` via
`services/audio.ts` (or use `LAZY_AUDIO_PART` when transcription runs through
the house Groq/Deepgram cascade first):

```typescript
import { processAudio } from "./orchestration/conversation-flow.ts";
import { uploadAudioFile } from "../services/audio.ts";

const { part: audioPart } = await uploadAudioFile(file);

const result = await processAudio(
  aiService,
  audioPart,
  conversationId,
  existingActionItems,
  existingNodes,
);
```

## Result Shape

`processText()` and `processAudio()` return a `ConversationFlowResult` with:

- `conversation`
- `transcript`
- `nodes`
- `edges`
- `actionItems`
- `summary`
- `statusUpdates`

Topic nodes include `label`, `emoji`, and `color`; edges include source/target
topic IDs and color.

## Flow

```text
Text or provider-specific audio part
    ↓
Transcription, if audio
    ↓
Parallel analysis
    ├── Topic/Node extraction
    ├── Action item extraction
    ├── Existing action status checks
    └── Summary generation
    ↓
Title generation
    ↓
ConversationFlowResult
```

## Markdown Export

Markdown export prompts live in `utils/markdownPrompts.ts` and are served by the
`/api/markdown` route via `utils/markdownService.ts`.
`aiService.generateMarkdown` runs the chosen prompt against the active provider.
(A future export-format registry will consolidate these — see the main
`CLAUDE.md` plan.)

## Test Coverage

Core tests live in `core/tests/` and cover:

- prompt builders & response parsing
- OpenRouter request formatting & direct-Gemini quota fallback
  (`geminiFallback.ts`)
- text/audio orchestration, parallel analysis & append reconciliation
- storage durability, IndexedDB journals & backup/share round-trips
- OKLCH theme contrast, Passport v2 parity & live-collab sanitizer parity

Run them with:

```bash
deno task test
```
