import VerticalLandingHead from "../../components/VerticalLandingHead.tsx";
import VerticalLandingPage from "../../components/VerticalLandingPage.tsx";

export default function ResearchLandingPage() {
  return (
    <>
      <VerticalLandingHead
        kind="research"
        lang="en"
        title="Qualitative Interview, Journalism & Case File Mapper — ProMapper"
        description="Map multi-speaker interviews, field notes, and depositions into connected entity graphs, speaker-attributed transcripts, and Unasked Questions briefs — 100% local-first."
        breadcrumbLabel="Research, Interviews & Case Files"
      />
      <VerticalLandingPage kind="research" lang="en" />
    </>
  );
}
