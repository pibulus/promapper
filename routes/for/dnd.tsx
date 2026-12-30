import VerticalLandingHead from "../../components/VerticalLandingHead.tsx";
import VerticalLandingPage from "../../components/VerticalLandingPage.tsx";

export default function DndLandingPage() {
  return (
    <>
      <VerticalLandingHead
        kind="dnd"
        lang="en"
        title="D&D & TTRPG Campaign Voice Mapping — Session Audio to Lore Graphs | ProMapper"
        description="Turn 4-hour chaotic D&D and tabletop RPG sessions into interactive lore topic maps, NPC connection graphs, quest action items, and 1-click Discord session recaps."
        breadcrumbLabel="D&D & TTRPG Campaign Studio"
        appName="ProMapper D&D Campaign Studio"
        ogImageAlt="ProMapper D&D Campaign Studio — Tabletop RPG Voice Mapping"
      />
      <VerticalLandingPage kind="dnd" lang="en" />
    </>
  );
}
