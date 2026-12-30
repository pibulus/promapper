import VerticalLandingHead from "../../components/VerticalLandingHead.tsx";
import VerticalLandingPage from "../../components/VerticalLandingPage.tsx";

export default function RolLandingPage() {
  return (
    <>
      <VerticalLandingHead
        kind="dnd"
        lang="es"
        title="Mapeo de partidas de rol y D&D — Del audio al mapa de tu campaña | ProMapper"
        description="Convierte sesiones caóticas de D&D y rol en mapas vivos: conexiones entre PNJs, misiones, botín y resúmenes en 1 clic para Discord."
        breadcrumbLabel="Partidas de Rol y D&D"
        appName="ProMapper para Partidas de Rol y D&D"
        ogImageAlt="ProMapper Rol y D&D — Mapeo de partidas de rol"
      />
      <VerticalLandingPage kind="dnd" lang="es" />
    </>
  );
}
