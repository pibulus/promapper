import { type PageProps } from "$fresh/server.ts";
import { asset } from "$fresh/runtime.ts";
import { setSsrLocale } from "@utils/i18n.ts";

export default function App({ Component, url }: PageProps) {
  const isEs = url?.pathname === "/es" || url?.pathname?.startsWith("/es/");
  const lang = isEs ? "es" : "en";
  setSsrLocale(lang);

  return (
    <html lang={lang}>
      <head>
        <meta charset="utf-8" />
        <script
          defer
          src="https://hits.madebypablo.app/beacon.js"
          data-site="promapper.app"
        >
        </script>
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />

        {/* Favicon & PWA Manifest */}
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
        <link
          rel="apple-touch-icon"
          sizes="180x180"
          href="/apple-touch-icon.png"
        />
        <link rel="manifest" href="/manifest.webmanifest" />

        {
          /* Theme Color — the header's warm near-white, so a phone's browser
            bar joins the page instead of sitting over the airy desk as a
            saturated peach stripe. */
        }
        <meta name="theme-color" content="#fffdf5" />

        {
          /* Inter (headers) + IBM Plex Mono (body) — as <link>s so the font
            fetch runs parallel to the stylesheet (the old @import inside
            styles.css serialized it behind the whole CSS download). */
        }
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&family=IBM+Plex+Mono:wght@400;500;600;700&display=swap"
        />

        {
          /* Icons — a self-hosted FontAwesome subset of the icons this app
             actually uses. The cdnjs stylesheet was 103KB and pulled a 156KB
             solid font for all of them; this pair is ~10KB and costs no
             third-party origin. Regenerate with scripts/build-fa-subset.py
             after adding a NEW fa-* icon, or its glyph renders as a blank
             box. */
        }
        <link
          rel="preload"
          as="font"
          type="font/woff2"
          href="/fonts/fa-solid-900.woff2"
          crossOrigin="anonymous"
        />
        <link rel="stylesheet" href={asset("/fa-subset.css")} />

        {
          /* Styles — styles.build.css is the Tailwind-compiled output of
            styles/styles.css (and its ordered partials in styles/), generated
            by `deno task build:css`. It is built ahead of time and committed
            because the Fresh tailwind plugin does not run on Deno Deploy. Edit
            styles/*.css, never this output.

            asset() appends Fresh's build id, so a CSS deploy lands instantly.
            Bare hrefs were served unversioned behind a 4h CDN TTL (verified
            Aug 20: cf-cache-status HIT, age 5151, on a deploy minutes old) —
            every style fix was invisible in production for hours, which is
            how a local build and the live site could disagree all afternoon. */
        }
        <link rel="stylesheet" href={asset("/styles.build.css")} />
        {
          /* Passport card — the canonical card.css, copied from
            utils/softstack-passport and committed; the parity test keeps the
            pair byte-identical. */
        }
        <link rel="stylesheet" href={asset("/passport-card.css")} />

        {
          /* FOUC prevention: apply saved theme CSS vars before first paint.
            Reads localStorage["promapper-theme"], looks up a minimal inline
            map of name → vars, and sets them on :root.
            Zero imports — intentionally self-contained. */
        }
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{
var saved=localStorage.getItem("promapper-theme");
if(!saved)return;
var parsed=JSON.parse(saved);
if(!parsed||typeof parsed!=="object"||parsed.v!==18)return;
var cv=null;
if(parsed.name==="SHUFFLE"){
if(!parsed.custom||!parsed.custom.vars)return;
cv=parsed.custom.vars;
}else if(parsed.vars){
cv=parsed.vars;
}
if(!cv||typeof cv!=="object"||Array.isArray(cv))return;
for(var ck in cv){if(Object.prototype.hasOwnProperty.call(cv,ck)&&ck.indexOf("--")===0&&typeof cv[ck]==="string"){document.documentElement.style.setProperty(ck,cv[ck]);}}
}catch(e){}})();`,
          }}
        />

        {
          /* Resize guard: stamps .is-resizing on <html> while the window is
            actively being resized so CSS can switch transitions off (see
            styles.css) — without it, breakpoint flips animate mid-drag and
            the layout "chases" the cursor. Self-contained on purpose. */
        }
        <script
          dangerouslySetInnerHTML={{
            __html:
              `(function(){var t;addEventListener("resize",function(){document.documentElement.classList.add("is-resizing");clearTimeout(t);t=setTimeout(function(){document.documentElement.classList.remove("is-resizing")},150)})})();`,
          }}
        />
        {
          /* MISSING THE DROPZONE MUST NOT NAVIGATE AWAY.
            The Magpie shelf and the upload box accept dropped files, which
            teaches people this app eats files — and then a drop that lands
            40px wide, on the map or the gap between cards, hits the BROWSER's
            default handler and replaces the whole board with a preview of
            their PDF. Autosave makes it recoverable; it still reads as a
            crash. Anything outside a real dropzone is swallowed instead.
            Inline and listener-based so it covers the page from first paint,
            including routes with no island mounted yet. */
        }
        <script
          dangerouslySetInnerHTML={{
            __html:
              `(function(){function outside(e){var t=e.target;return !(t&&t.closest&&t.closest("[data-dropzone]"))}` +
              `["dragover","drop"].forEach(function(n){addEventListener(n,function(e){if(outside(e))e.preventDefault()},false)})})();`,
          }}
        />
      </head>
      <body>
        <a href="#main-content" class="skip-link">
          {isEs ? "Ir al contenido" : "Skip to content"}
        </a>
        <div class="scroll-progress" aria-hidden="true"></div>
        <Component />
      </body>
    </html>
  );
}
