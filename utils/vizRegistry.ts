/**
 * Visualization Registry
 *
 * Single source of truth for the topic-map visualizations.
 *   - map     : Interactive force / spread / radial constellation
 *   - threads : Scannable outline cards with typed links, quotes & actions
 */

import type { ComponentType } from "preact";
import EmojimapViz from "@islands/EmojimapViz.tsx";
import TopicThreadsViz from "@islands/TopicThreadsViz.tsx";

export interface VizEntry {
  id: string;
  label: string;
  /** FontAwesome icon class shown in the switcher. */
  icon: string;
  component: ComponentType;
}

export const vizRegistry: VizEntry[] = [
  {
    id: "map",
    label: "Map",
    icon: "fa-diagram-project",
    component: EmojimapViz,
  },
  {
    id: "threads",
    label: "Threads",
    icon: "fa-layer-group",
    component: TopicThreadsViz,
  },
];

export const defaultVizId = vizRegistry[0].id;
