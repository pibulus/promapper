/**
 * Markdown Maker Preset Prompts
 *
 * The export format registry — adding a format is one entry here (growth
 * pattern). Each entry carries a FontAwesome icon + one-line description for
 * the picker, the prompt body, and (optionally) which formats to suggest when
 * the content doesn't suit this one.
 *
 * Format-mismatch contract: presets with `suggestInstead` get a shared clause
 * (buildExportPrompt) telling the model to reply with a single line starting
 * with FORMAT_MISMATCH_PREFIX instead of forcing a bad export. The drawer
 * detects that prefix and shows it as a friendly hint rather than a "success".
 */

export interface MarkdownPrompt {
  id: string;
  label: string;
  /** FontAwesome icon class, e.g. "fa-newspaper" */
  icon: string;
  /** One-liner for the picker (tooltip / hint line) */
  description: string;
  /**
   * Two or three words for the chip face. `description` is written for a
   * tooltip and runs 40-56 chars, which wraps to three lines in a half-width
   * card and turns the grid into a wall. This is the same promise, shorter.
   */
  short: string;
  prompt: string;
  /** Format ids to suggest when the content doesn't fit. Omit = always works. */
  suggestInstead?: string[];
}

export const FORMAT_MISMATCH_PREFIX = "FORMAT_MISMATCH:";

/**
 * Detect a format-mismatch refusal and return the friendly sentence, or null
 * for a normal export.
 *
 * Deliberately looser than `startsWith`: the model is told to lead with the
 * sentinel, but a stray code fence, a `**bold**` wrapper, or a leading blank
 * line used to turn a refusal into a "successful export" whose entire content
 * was the refusal sentence. We only look at the FIRST non-empty line, so a
 * genuine document that happens to mention the token later is unaffected.
 */
export function parseFormatMismatch(result: string): string | null {
  // First line with real content — skipping a leading code fence, which the
  // model adds despite being told not to, and which would otherwise hide the
  // sentinel behind a "```" line.
  const firstLine = result
    .split("\n")
    .find((l) => l.trim() && !l.trim().startsWith("```")) ?? "";
  const idx = firstLine.indexOf(FORMAT_MISMATCH_PREFIX);
  if (idx === -1) return null;
  // Everything after the sentinel, minus markdown noise the model may add.
  const message = firstLine
    .slice(idx + FORMAT_MISMATCH_PREFIX.length)
    .replace(/[*`_]/g, "")
    .trim();
  return message || "That format doesn't quite fit this conversation.";
}

/**
 * Shared grounding preamble — the server wraps the transcript in labeled
 * context blocks (see core/export/exportContext.ts); this tells every format
 * to actually use them instead of re-deriving from raw text.
 */
const CONTEXT_GROUNDING =
  `You will receive structured context blocks: PROJECT TITLE, CURRENT SUMMARY, OPEN/COMPLETED ACTION ITEMS (with assignees, due dates, and checkoff reasons), TOPICS with their connections, optional USER NOTES and SAVED REFERENCES & LINKS, and the TRANSCRIPT. Ground your output in those blocks — reuse the exact names, tasks, links, notes, and topics rather than inventing anything. Write in the same language as the conversation (e.g. Spanish if the transcript is in Spanish, English if English).`;

const CONTEXT_PREAMBLE =
  `${CONTEXT_GROUNDING} Output clean Markdown only — zero preamble ("Here is…", "In this conversation…"), zero corporate throat-clearing, and no outer code fences.`;

/**
 * The one preset whose output is NOT markdown: it emits Slideomatic deck JSON
 * which the drawer validates and turns into an "Open the deck" link
 * (utils/deckExport.ts). buildExportPrompt skips the markdown clause for it.
 */
export const DECK_PROMPT_ID = "slide-deck";

// Curated to EIGHT markdown formats on purpose (July 22 trim — was 12 and
// read as a wall) plus the Deck handoff (Aug 15 — a different output channel,
// not a ninth flavor of markdown);
// the drawer SHOWS a contextual six of these (pickExportFormats, July 23).
// Every format maps to a real ProMapper persona: meetings (Meeting, What got
// done, Plan), research groups (Research), voice notes (Journal), everything
// (Summary, Unasked), joy (Haiku). One-off formats are what the custom
// prompt is for — resist re-adding overlapping presets.
export const markdownPrompts: MarkdownPrompt[] = [
  {
    id: "done-report",
    label: "Done",
    icon: "fa-clipboard-check",
    description: "What got done so far — and what's still open",
    short: "Progress so far",
    prompt:
      `Write a warm, factual progress report from this conversation's action items and context. Lead with what has been COMPLETED (group by person where assignees exist, note anything the AI checked off from later conversation). Follow with what's still open. Close with a one-line pulse of the project. Plain headings, short lines, no corporate fluff.`,
    suggestInstead: ["summary-report"],
  },
  {
    id: "meeting-minutes",
    label: "Meeting",
    icon: "fa-users",
    description: "Minutes: who was there, what was decided, what's next",
    short: "Who, what, next",
    prompt: `Write sharp, skimmable meeting minutes people will actually read:
- Open with \`# [Project Title]\` and a compact metadata line (participants if named, plus a 1-sentence purpose).
- **Decisions Locked**: bullet every concrete decision or agreement reached (skip this heading only if zero decisions were made).
- **Key Discussion Threads**: group substance by topic rather than chronological rambling — 2 to 5 tight bullets with specific numbers, tradeoffs, and speaker attributions where useful. Weave in any USER NOTES or SAVED REFERENCES naturally.
- **Next Steps**: GitHub task-list checkboxes (\`- [ ]\`) for open items and (\`- [x]\`) for items completed during the session, keeping real \`@Owner\` names and timeframes only when stated.`,
    suggestInstead: ["summary-report", "research-notes"],
  },
  {
    id: "summary-report",
    label: "Summary",
    icon: "fa-align-left",
    description: "A tight overview of the key points and outcomes",
    short: "The short version",
    prompt:
      `Write a crisp, high-signal executive brief of this conversation — zero filler, zero "the speakers discussed" padding:
- **Bottom Line**: 2 to 3 direct sentences capturing what this is really about and where it landed.
- **Key Takeaways**: 3 to 6 bold-lead bullets (\`- **Lead** — concrete detail\`) covering the core insights, decisions, and connections across topics and notes.
- **Open Loops & Next Moves**: compact bullets or \`- [ ]\` checkboxes for what remains unresolved or queued next (omit if the input is tiny and has none).
Scale length proportionally: a 30-second voice note gets a tight 5-line brief; a 45-minute session gets a thorough one-pager.`,
  },
  {
    id: "action-plan",
    label: "Plan",
    icon: "fa-list-check",
    description: "Structured execution plan with checkboxes, owners & sequence",
    short: "Tasks and sequence",
    prompt:
      `Turn this conversation's action items, topic dependencies, notes, and context into a clear, actionable Execution Plan using real Markdown checkboxes (\`- [ ]\` and \`- [x]\`):
- Open with \`# [Project Title] — Action Plan\` and a 1-sentence **Goal** stating what success looks like.
- Organize open work in logical execution order (respecting any \`depends on\` / \`blocks\` topic connections). If there are 4+ tasks, group them under sensible phase or workstream \`##\` headings (e.g. **Now / Immediate**, **Next**, **Follow-ups**); if 1–3 tasks, keep a single clean list.
- Format each task on ONE clean line: \`- [ ] **Task description** — @Assignee · *Timeframe or dependency*\` (include \`@Assignee\` or timeframe ONLY when explicitly known from the context; never write "Assignee: Unassigned" or "Timeframe: TBD"). Add a short indented sub-bullet only when transcript/notes contain a crucial spec, link, or constraint for that task.
- If COMPLETED ACTION ITEMS exist, include a brief \`## Completed\` section with \`- [x]\` checkboxes so progress is visible.
- Close with **Blockers / Watchouts** (1–3 bullets) ONLY if real risks or open dependencies were raised.`,
    suggestInstead: ["summary-report"],
  },
  {
    id: "research-notes",
    label: "Research",
    icon: "fa-flask",
    description: "Findings, methods, sources, and open questions",
    short: "Findings, questions",
    prompt: `Synthesize this conversation into structured Research Group Notes:
- \`# [Project Title] — Research Notes\`
- **Core Question & Context**: 2–3 sentences framing the problem or hypothesis under study.
- **Findings & Observations**: specific empirical points, patterns, or arguments surfaced, citing speakers where helpful.
- **Methods, Tools & Sources**: datasets, scripts, protocols, USER NOTES, and SAVED REFERENCES & LINKS mentioned.
- **Open Questions & Next Experiments**: unresolved tensions plus \`- [ ]\` checkboxes for concrete follow-up runs or readings.`,
    suggestInstead: ["summary-report", "meeting-minutes"],
  },
  {
    id: "journal-entry",
    label: "Journal",
    icon: "fa-feather",
    description: "A reflective entry with a little wisdom in it",
    short: "A reflective entry",
    prompt:
      `If this conversation contains personal insights, experiences, or reflective content, transform it into a thoughtful journal entry with:
• Key reflections
• Personal/professional impact
• Mindful observations
• A touch of wisdom (quote, tarot insight, or philosophical perspective)`,
    suggestInstead: ["summary-report"],
  },
  {
    id: "unasked",
    label: "Unasked",
    icon: "fa-circle-question",
    description: "Open threads and the questions nobody asked",
    short: "Loose ends",
    // Deliberately NOT a "bias detector" (the donor app had one; Pablo's
    // ruling: diagnosing people's reasoning is technocratic — out). This
    // surfaces the conversation's open threads with curiosity, not verdicts.
    prompt:
      `Read this conversation for what it circles but never lands on. Surface:
• Open threads — things raised and then dropped without resolution
• Quiet assumptions — what everyone treated as settled without ever saying so
• The unasked questions — the two or three questions that, if someone had asked them, would have changed the conversation
Ground each one in a specific moment (quote or closely paraphrase, with the speaker). No diagnosing anyone, no labels, no scoring — this is a curious friend pointing at loose ends, not an audit. End with the single question most worth asking at the next conversation.`,
    suggestInstead: ["summary-report"],
  },
  {
    id: DECK_PROMPT_ID,
    label: "Deck",
    // fa-display, not fa-person-chalkboard: the self-hosted FA subset
    // (static/fa-subset.css) only carries icons already in the app.
    icon: "fa-display",
    description: "The whole map as slides, ready to present",
    short: "Ready to present",
    prompt:
      `Turn this conversation into a short presentation deck (6 to 9 slides) as JSON for a slide app.

Return ONLY a JSON array of slide objects — no markdown wrapper, no code fences, no prose before or after.

VALID SLIDE TYPES (use ONLY these, never invent new ones):
- "title" — keys: type, title, subtitle
- "standard" — keys: type, badge, headline, body:["line","line"]
- "quote" — keys: type, quote, attribution
- "pillars" — keys: type, badge, headline, pillars:[{title,body}]

SHAPE OF THE DECK:
1. Open with a "title" slide: the project title, with a subtitle that frames what this is really about.
2. Follow with 3 to 6 content slides covering the key themes — "standard" for narrative points, "pillars" when 2 to 4 parallel ideas belong together. Real substance from the conversation, not a list of topic names.
3. If someone said something genuinely memorable, give it a "quote" slide with the speaker as attribution.
4. Close with a "standard" slide (badge: "Next steps") of the open action items with their owners. If everything is done, close with the outcome instead.

RULES:
- "body" is always an array of strings; each string is one line or bullet.
- Keep slides light: at most 5 body lines per slide, headlines under 10 words.
- This is a presentation, not a dump — pick what matters and give it an arc.`,
  },
  {
    id: "campaign-chronicle",
    label: "Chronicle",
    icon: "fa-dice-five",
    description: "TTRPG campaign log: NPCs, locations, quests, loot & recap",
    short: "Campaign recap",
    prompt:
      `Transform this tabletop gaming / roleplay session into a structured, atmospheric Campaign Chronicle formatted in clean Markdown for Discord or Obsidian:
• 🛡️ **Dramatis Personae**: Key NPCs encountered, factions, and their motives/deals.
• 🗺️ **Locations & Lore**: Places visited, ruins explored, and world secrets uncovered.
• ⚔️ **Active Quests & Plot Hooks**: Outstanding objectives with party assignees and deadlines.
• 💰 **Loot, Coin & Artifacts**: Items found, gold splits, and magical gear.
• 📖 **The Story So Far**: A tight 2-3 paragraph narrative recap capturing the drama, humor, and pivotal decisions of the session.`,
    suggestInstead: ["summary-report", "meeting-minutes"],
  },
  {
    id: "haiku",
    label: "Haiku",
    icon: "fa-leaf",
    description: "The whole thing, distilled to seventeen syllables",
    short: "Seventeen syllables",
    prompt:
      "Distill the essence of this conversation into a haiku or a compact haiku sequence. Preserve the core idea and tone rather than forcing every detail into the poem.",
  },
];

/**
 * Full prompt sent to the server for a preset: grounding preamble + format
 * body + (when the format can mismatch) the sentinel clause. Suggested labels
 * are derived from the registry so they can never drift from the real ones.
 */
export function buildExportPrompt(preset: MarkdownPrompt): string {
  // The deck preset outputs JSON — the markdown clause would fight it.
  const preamble = preset.id === DECK_PROMPT_ID
    ? CONTEXT_GROUNDING
    : CONTEXT_PREAMBLE;
  const parts = [preamble, preset.prompt];
  const alternatives = (preset.suggestInstead ?? [])
    .map((id) => markdownPrompts.find((p) => p.id === id)?.label)
    .filter(Boolean);
  if (alternatives.length) {
    parts.push(
      `If the content genuinely doesn't suit this format, reply with exactly one line: "${FORMAT_MISMATCH_PREFIX} " followed by a short friendly sentence suggesting the ${
        alternatives.join(" or ")
      } format instead. No other text in that case.`,
    );
  }
  return parts.join("\n\n");
}

/** Traits the format picker looks at — kept primitive so it's testable. */
export interface ConversationTraits {
  actionItemCount: number;
  completedActionCount: number;
  topicCount: number;
  transcriptLength: number;
  speakerCount: number;
}

/** The drawer shows exactly this many formats — contextual six of the
 * eight-format registry (July 23 ruling). */
export const EXPORT_SLOTS = 6;

/**
 * Pick the six formats that fit this conversation, best fit first. Cheap
 * heuristics on shape, not content: multiple voices reads like a meeting,
 * one voice like a journal, finished work earns "What got done", something
 * tiny is best distilled. The two left out aren't gone — the custom prompt
 * can still describe anything, and every format keeps its mismatch clause.
 */
export function pickExportFormats(
  traits: ConversationTraits,
): MarkdownPrompt[] {
  const {
    actionItemCount,
    completedActionCount,
    topicCount,
    transcriptLength,
    speakerCount,
  } = traits;

  const score: Record<string, number> = {
    "meeting-minutes": speakerCount >= 2 ? 90 : 0,
    "journal-entry": speakerCount <= 1 && transcriptLength >= 300 ? 88 : 5,
    "done-report": completedActionCount >= 1 ? 85 : 0,
    "action-plan": actionItemCount >= 1 ? 80 : 12,
    "research-notes": topicCount >= 6 ? 75 : 15,
    "summary-report": 70,
    "unasked": transcriptLength >= 600 ? 60 : 8,
    "campaign-chronicle": speakerCount >= 3 && transcriptLength >= 600
      ? 72
      : speakerCount >= 2 && transcriptLength >= 400
      ? 64
      : 10,
    "haiku": transcriptLength > 0 && transcriptLength < 600 ? 65 : 30,
    // Deck lives in its own dedicated Slide-o-Matic studio card in the drawer,
    // so pickExportFormats reserves all 6 grid slots for Markdown document presets.
  };

  return markdownPrompts
    .filter((p) => p.id !== DECK_PROMPT_ID)
    .map((p, i) => ({ p, s: score[p.id] ?? 0, i }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, EXPORT_SLOTS)
    .map((x) => x.p);
}
