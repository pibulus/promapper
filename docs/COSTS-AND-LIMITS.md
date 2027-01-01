# Costs, limits, and the self-checkoff — design thinking (2026-07-18)

A sit-down think, grounded in the actual code (`core/ai/prompts.ts` checkoff
prompt, `core/ai/helpers.ts` parser, `services/requestGuard.ts`) and live
OpenRouter prices checked the same day. Two topics, one underlying question:
what does a careless user cost, and does the magic still work?

## 1. The self-checkoff

**State**: pending items + NEW transcript text → flash-lite → JSON status flips
with reasons. Parsing is defensive (unknown ids dropped, bad JSON → empty
array). Merge stamps `ai_checked` + `checked_reason`; ✨ chip + undo exist.
Plumbing: solid. Model knob: `OPENROUTER_STATUS_MODEL` (default = general
flash-lite — deliberate, it runs every append + every 30s live round).

**The real risk is error asymmetry, and the prompt doesn't know it.**

- Missed checkoff → user taps it themselves. Cheap.
- FALSE checkoff → a real task hides in the done drawer. The worst failure the
  app can have. The live loop rolls these dice every 30s against ambiguous
  chatter ("we talked about the pig thing" ≠ it's done).
- The current prompt is neutral ("determine if any have been completed") — a
  cheap model with a neutral prompt is an eager matcher.

**Plan (in order):**

1. **Precision-biased prompt rewrite (free, biggest lever).** Flip a status only
   when the words say the work HAPPENED (past tense, "done", "fixed", "sent it")
   — never because it was discussed, planned, or intended. When unsure, return
   []. Also: only flip completed→pending when the words clearly say it turned
   out NOT done.
2. **Checkoff eval script** (`scripts/` or a deno task): ~12–20 fixture
   utterances in the app's weird-human voice with expected flips, run against
   the live API (~1¢/run). Decides flash-lite vs Haiku with evidence. Front-load
   the pain; flip the knob only if the data says so.
3. Model stays flash-lite until (2) says otherwise. Haiku on checkoff would be
   ~18¢/meeting-hour vs ~4¢ — affordable, but only pay it for proven quality.

## 2. Costs per unit (live-checked prices, 2026-07-18)

| Thing                                                                                                     | Cost                         |
| --------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Meeting-hour, all-in (transcription ~115K audio tokens on flash-latest + live-analysis rounds + checkoff) | ~25–35¢                      |
| One append (5 min voice note, full analysis)                                                              | ~3–5¢                        |
| One Bishop question (Haiku, ~20K context)                                                                 | ~2¢                          |
| One export (Haiku)                                                                                        | ~1–2¢                        |
| Heavy $9 subscriber (20 meeting-hrs/mo)                                                                   | ~$5 worst case, $1–2 typical |

Margin works without cleverness. The unit that bounds everything is **audio
minutes** — meter those, the rest follows.

## 3. Free tier: limit QUANTITY, never quality

Pushback on the earlier "free = flash-lite only" sketch: the demo IS the funnel,
the quality delta costs fractions of a cent, and a degraded first impression is
the most expensive thing on this page. Instead:

- Superseded: the 2026-07 sketches (saved-map counts, minute/audio-hour
  estimates, a $9/mo tier) are historical. The shipped policy is the
  byte-metered per-UTC-day allowance and the three Passport doors in Section 5;
  there is no monthly or annual audio accumulator.

## 4. Enforcement without an accounts system

Three layers, simplest-first — "can't scale IS the feature" helps here:

1. **OpenRouter provisioned-key spend cap (ZERO code).** A monthly $ ceiling on
   the key itself. No bug, abuser, or runaway loop can exceed it. The single
   highest-value item on this page. Pablo action: create the capped key in the
   OpenRouter console, keys-sync it.
2. **Make the existing guard honest.** The 60/min in-memory limiter WORKS on a
   long-lived process (Pi deploy, like the fleet) — the "broken on Deno Deploy"
   caveat only bites there. Add a second DAILY per-IP ledger (same Map pattern,
   24h window, ~200 AI calls/day) so patient scrapers can't ride under the burst
   limit forever.
3. **License key instead of accounts.** Gumroad/LemonSqueezy-style key, pasted
   once, localStorage, validated server-side on the expensive routes
   (`/api/live/*`; cloud audio bytes past the free allowance). Free limits keyed
   on device-id + IP — resettable by a determined nerd, and that's acceptable:
   layers 1–2 bound the damage.

## Next moves (when ready to build)

- [x] Checkoff prompt rewrite + eval fixture script — DONE 2026-07-18.
      **Verdict: precision-prompted flash-lite went 14/14 clean (zero false
      positives); Haiku 13/14 (its one miss a harmless pending→pending no-op).
      The knob stays on flash-lite, by evidence.** Re-run any time:
      `deno task eval:checkoff`. Bonus: the eval exposed a real parser bug
      (fenced JSON + trailing explanation prose lost ALL results down every JSON
      path) — fixed in cleanJsonResponse, plus a merge guard so no-op flips
      can't stamp phantom ai_checked sparkles.
- [x] Daily per-IP ledger — DONE 2026-07-18. `API_DAILY_LIMIT` (default 1000
      calls/day — one meeting-hour is ~300, so honest use never touches it; 0
      disables). **DURABLE since 2026-07-31**: `services/durableBudget.ts`,
      backed by Deno KV (`promapper-budgets`). It previously lived in a
      module-scoped Map, which on Deno Deploy means per-request isolates — so
      this ceiling and the global one were not actually enforced in production.
      Verified by three "Fresh ready" isolate boots inside one minute of live
      traffic. Window is now a UTC calendar day, not a rolling 24h. Verify:
      `deno test core/tests/guard_budget_integration_test.ts`.
- [ ] OpenRouter spend-capped key (Pablo, console, 5 minutes)
- [x] Audio budget meter — DONE 2026-07-18, wired into /api/process,
      /api/append, /api/live/chunk. Metered in BYTES (exact, no codec guessing —
      ~12KB/s opus, 10 min ≈ 7MB). `AUDIO_BYTES_PER_DAY` ships 0 (DISABLED) —
      flipping the free tier on at launch is one env var. Keyed per IP today;
      add the device-id half when the license-key work lands.
- [x] License-key check & 3-tier cloud audio budget + On-Device Whisper overflow
      — DONE 2026-10-28 (see Section 5 below).

## 5. Shipped 2026-10-28 (policy updated Jan 2027): Passes, Daily Cloud Audio Bytes & On-Device Whisper Overflow

1. **Three Passport doors (`services/supporterPass.ts`,
   `signals/supporterStore.ts`, `islands/SupporterModal.tsx`)**:
   - **Free (`$0`)**: unlimited local text maps, all 8 export formats, free BYOK
     key routing, and a daily fair-use cloud audio allowance metered in **bytes
     per UTC calendar day** (`AUDIO_BYTES_PER_DAY`, default `0` = disabled).
     First homepage take records up to 60 minutes.
   - **Solo Pass (`$49 AUD` / 1 year, no auto-renewal)**: daily fair-use cloud
     audio allowance metered in bytes per UTC calendar day
     (`SUPPORTER_AUDIO_BYTES_PER_DAY`, default `0` = disabled), automatic
     On-Device Whisper overflow (`tiny` ~75 MB, `base` ~140 MB, `small` ~250 MB
     with WebGPU + WASM fallback), full collaborative live rooms, 75-minute
     first take, and 4-hour marathon takes with rolling 15-minute checkpoints in
     the Add-take recorder on an open map.
   - **Guild, Lab & Practice Pass (`$99 AUD` / 1 year, no auto-renewal)**: up to
     5 seats, **4× the Solo daily cloud audio byte allowance** when configured
     (i.e. `SUPPORTER_AUDIO_BYTES_PER_DAY × 4`), same recording ceilings and
     On-Device Whisper overflow.
   - **Lifetime passes** are exempt from cloud audio byte caps; **BYOK keys**
     pay their own provider bill and are excluded from the house audio budget.
   - There is **no monthly or annual audio allowance**; budgets reset at the UTC
     calendar-day boundary. Byte estimates are private operator config, not sold
     as fixed minutes.
2. **Recording ceilings (`islands/UploadIsland.tsx`,
   `islands/AudioRecorder.tsx`)**:
   - First take (homepage Porch recorder, non-rolling): **60 minutes free**, 75
     minutes with a Pass or BYOK.
   - Add-take recorder on an open map: **60 minutes free**, 4 hours with a Pass
     or BYOK, slicing rolling 15-minute checkpoints mapped in the background.
   - Public copy states where long recording lives before capture: 4-hour
     marathons belong to the Add-take recorder; the first take is 60 minutes (75
     with a pass).
3. **Graceful cloud-to-local overflow (`services/requestGuard.ts`,
   `utils/apiClient.ts`, `utils/offlineWhisper.ts`,
   `static/whisper-worker.js`)**:
   - When the daily cloud audio byte allowance is exhausted on `/api/process`,
     `/api/append`, or `/api/live/chunk`, `guardAudioBudget()` returns
     `429 { error, use_local_whisper: true }` for both free and supporter tiers.
   - `submitAudioWithWhisperRescue()` in `utils/apiClient.ts` catches that 429
     (and 5xx when a Whisper model is already cached), transcribes the audio
     blob locally inside `static/whisper-worker.js` (loaded from CDN inside a
     Web Worker so the server never bundles `@huggingface/transformers`), and
     submits pure text. If no model is cached yet, the client shows the expected
     download size (~75/140/250 MB) while it fetches one.
4. **Share link lifetimes**:
   - Compressed URL shares (`?data=...`) are self-contained copies inside the
     link: no server copy and no expiry.
   - Hosted `/shared/<id>` snapshots expire after up to 30 days.
   - Local-only fallback shares work only in the current browser.
