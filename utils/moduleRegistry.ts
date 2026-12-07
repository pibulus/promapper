/**
 * Module registry — the rack.
 *
 * A module is a card that plugs into the dashboard grid and reads/writes the
 * conversation JSON (the bus). Adding one is drop-a-file + register-a-line,
 * same seam as vizRegistry and the export formats. Full ruleset:
 * docs/MODULES.md.
 *
 * Modules ship OFF by default and are switched on in the rack (the ghost
 * tile at the end of the dashboard). Render order defaults to registry
 * order; dragging cards writes the user's own arrangement
 * (@signals/boardOrderStore).
 */

import type { ComponentChildren, ComponentType } from "preact";
import type { BoardSize } from "@utils/boardLayout.ts";
import NotesModule from "@islands/modules/NotesModule.tsx";
import AskModule from "@islands/modules/AskModule.tsx";
import TakesModule from "@islands/modules/TakesModule.tsx";
import SoundModule from "@islands/modules/SoundModule.tsx";
import MagpieModule from "@islands/modules/MagpieModule.tsx";
import DiceModule from "@islands/modules/DiceModule.tsx";

/** The 1:2:3 row system (utils/boardLayout.ts): small = 1 unit, medium = 2,
 * tall = 3. This is the module's DEFAULT — users cycle sizes per card. */
export type ModuleSize = BoardSize;

export interface ModuleProps {
  /** True when rendered inside a shared FlipCard (FlipCard owns corner controls). */
  inFlipCard?: boolean;
  /** Optional inline S/M/L size cycler rendered left of close/flip in the header. */
  sizeControl?: ComponentChildren;
  /** Optional animated hide handler provided by DashboardIsland so [×] FLIP-glides
   * sibling cards + plays the same tactile cue as the Customize drawer. */
  onHide?: () => void;
}

export interface ModuleEntry {
  id: string;
  /** Sentence case, warm, no jargon. */
  name: string;
  /** One line for the rack — what it does, in the app's voice. */
  tagline: string;
  /** FULL FontAwesome class, `fa-` prefix included. The prefix is not
   * optional bookkeeping: scripts/build-fa-subset.py finds the icons to keep
   * by scanning source for literal `fa-*` tokens, so a name assembled at
   * render time (`fa-${icon}`) is invisible to it and ships as a blank box. */
  icon: string;
  size: ModuleSize;
  /** False locks the module to its default size and omits the header size cycler. */
  resizable?: boolean;
  /** True keeps the module out of the public shelf/Customize list unless explicitly enabled. */
  hidden?: boolean;
  component: ComponentType<ModuleProps>;
}

export const moduleRegistry: ModuleEntry[] = [
  {
    id: "notes",
    name: "Notes",
    tagline: "A scratch pad that stays with this conversation.",
    icon: "fa-note-sticky",
    size: "medium",
    component: NotesModule,
  },
  {
    id: "ask",
    name: "Ask",
    tagline: "Ask a question — answered from this conversation only.",
    icon: "fa-comment",
    size: "medium",
    component: AskModule,
  },
  {
    id: "magpie",
    name: "Magpie",
    tagline: "A shelf for shiny things — drop files, links, scraps.",
    icon: "fa-gem",
    size: "medium",
    component: MagpieModule,
  },
  {
    id: "takes",
    name: "Takes",
    tagline: "Every recording kept — listen back, see what each one changed.",
    icon: "fa-record-vinyl",
    size: "medium",
    component: TakesModule,
  },
  {
    id: "sound",
    name: "Sound",
    tagline: "Radio and a hum for your head — one dial.",
    icon: "fa-radio",
    size: "small",
    resizable: false,
    component: SoundModule,
  },
  {
    id: "dice",
    name: "Dice",
    tagline: "Tabletop dice tray — d4 to d100 with modifier and log.",
    icon: "fa-dice-five",
    size: "medium",
    hidden: true,
    component: DiceModule,
  },
];
