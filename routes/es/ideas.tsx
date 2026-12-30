import VerticalLandingHead from "../../components/VerticalLandingHead.tsx";
import VerticalLandingPage from "../../components/VerticalLandingPage.tsx";

export default function IdeasLandingPage() {
  return (
    <>
      <VerticalLandingHead
        kind="brainstorming"
        lang="es"
        title="De Notas de Voz a Mapas Mentales y Planes de Proyecto — ProMapper"
        description="Convierte notas de voz largas, lluvia de ideas y apuntes sueltos en constelaciones visuales de temas, siguientes pasos y planes en Markdown."
        breadcrumbLabel="Notas de Voz y Lluvia de Ideas"
      />
      <VerticalLandingPage kind="brainstorming" lang="es" />
    </>
  );
}
