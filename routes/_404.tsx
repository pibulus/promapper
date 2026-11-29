import { Head } from "$fresh/runtime.ts";
import { UnknownPageProps } from "$fresh/server.ts";

export default function Error404({ url }: UnknownPageProps) {
  const es = url.pathname === "/es" || url.pathname.startsWith("/es/");

  return (
    <>
      <Head>
        <title>
          {es
            ? "Esta página se salió del mapa | ProMapper"
            : "This page wandered off | ProMapper"}
        </title>
        <meta name="robots" content="noindex, nofollow" />
        <meta
          name="description"
          content={es
            ? "Nada fijado en este punto. El mapa está a un clic de vuelta."
            : "Nothing pinned at this spot. The map is one click back."}
        />
      </Head>
      <main
        id="main-content"
        class="mapper-scene min-h-screen flex items-center justify-center px-6"
      >
        <div class="shared-panel max-w-md">
          <div class="shared-panel__icon" aria-hidden="true">
            <i class="fa fa-compass" aria-hidden="true"></i>
          </div>
          <p class="font-mono text-xs font-bold uppercase tracking-[0.18em] mb-2 opacity-80">
            404 · ProMapper
          </p>
          <h1 class="shared-panel__title">
            {es ? "Esta página se salió del mapa." : "This page wandered off."}
          </h1>
          <p class="shared-panel__body mb-6">
            {es
              ? "No hay nada fijado en esta dirección. El enlace pudo cambiar o tener una letra de más."
              : "Nothing is pinned at this address. It may have moved, or the link picked up a typo along the way."}
          </p>
          <a href={es ? "/es" : "/"} class="btn btn--accent">
            {es ? "Volver a ProMapper" : "Back to ProMapper"}
          </a>
        </div>
      </main>
    </>
  );
}
