import VerticalLandingHead from "../../components/VerticalLandingHead.tsx";
import VerticalLandingPage from "../../components/VerticalLandingPage.tsx";

export default function InvestigacionLandingPage() {
  return (
    <>
      <VerticalLandingHead
        kind="research"
        lang="es"
        title="Mapeo de Entrevistas, Periodismo e Investigación de Campo — ProMapper"
        description="Convierte entrevistas, testimonios y notas de campo en grafos de temas conectados, transcripciones por hablante y reportes de Preguntas No Hechas — local en tu navegador."
        breadcrumbLabel="Investigación y Entrevistas"
      />
      <VerticalLandingPage kind="research" lang="es" />
    </>
  );
}
