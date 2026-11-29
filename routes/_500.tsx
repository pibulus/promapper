import { Head } from "$fresh/runtime.ts";
import { ErrorPageProps } from "$fresh/server.ts";

export default function Error500({ url }: ErrorPageProps) {
  const es = url.pathname === "/es" || url.pathname.startsWith("/es/");

  return (
    <>
      <Head>
        <title>
          {es
            ? "El mapa tropezó un segundo | ProMapper"
            : "Map hit a snag | ProMapper"}
        </title>
        <meta name="robots" content="noindex, nofollow" />
        <meta
          name="description"
          content={es
            ? "Un tropiezo pasajero — todos los mapas locales siguen intactos."
            : "A brief snag — local maps stay intact."}
        />
      </Head>
      <main
        id="main-content"
        class="mapper-scene min-h-screen flex items-center justify-center px-6"
      >
        <div class="shared-panel max-w-md">
          <div class="shared-panel__icon" aria-hidden="true">
            <i class="fa fa-wrench" aria-hidden="true"></i>
          </div>
          <p class="font-mono text-xs font-bold uppercase tracking-[0.18em] mb-2 opacity-80">
            500 · ProMapper
          </p>
          <h1 class="shared-panel__title">
            {es ? "El mapa tropezó un segundo." : "Map hit a snag."}
          </h1>
          <p class="shared-panel__body mb-6">
            {es
              ? "Este paso se trabó un momento. Los mapas guardados siguen intactos — recarga o vuelve a la mesa."
              : "This step stumbled for a beat. Saved maps stay safe on the device — reload or head back to the table."}
          </p>
          <a href={es ? "/es" : "/"} class="btn btn--accent">
            {es ? "Volver a ProMapper" : "Back to ProMapper"}
          </a>
        </div>
      </main>
    </>
  );
}
