import { Head } from "$fresh/runtime.ts";
import {
  VERTICAL_CONFIG,
  type VerticalKind,
  type VerticalOffer,
} from "../utils/verticalConfig.ts";
import { getStructuredOffers } from "../utils/offerPolicy.ts";

export interface VerticalLandingHeadProps {
  kind: VerticalKind;
  lang: "en" | "es";
  title: string;
  description: string;
  breadcrumbLabel: string;
  appName?: string;
  ogImageAlt?: string;
}

function defaultOffers(lang: "en" | "es"): readonly VerticalOffer[] {
  return getStructuredOffers(lang);
}

export default function VerticalLandingHead({
  kind,
  lang,
  title,
  description,
  breadcrumbLabel,
  appName,
  ogImageAlt,
}: VerticalLandingHeadProps) {
  const entry = VERTICAL_CONFIG[kind];
  const copy = entry[lang];
  const enUrl = `https://promapper.app${copy.enPath}`;
  const esUrl = `https://promapper.app${copy.esPath}`;
  const canonicalUrl = lang === "es" ? esUrl : enUrl;
  const offers = copy.offers ?? defaultOffers(lang);

  return (
    <Head>
      <title>{title}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={canonicalUrl} />
      <link rel="alternate" hrefLang="en" href={enUrl} />
      <link rel="alternate" hrefLang="es" href={esUrl} />
      <link rel="alternate" hrefLang="x-default" href={enUrl} />

      {/* Open Graph */}
      <meta property="og:type" content="website" />
      <meta property="og:site_name" content="ProMapper" />
      <meta property="og:locale" content={lang === "es" ? "es_MX" : "en_US"} />
      <meta
        property="og:locale:alternate"
        content={lang === "es" ? "en_US" : "es_MX"}
      />
      <meta property="og:url" content={canonicalUrl} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:image" content="https://promapper.app/og-image.png" />
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />
      <meta property="og:image:alt" content={ogImageAlt ?? title} />

      {/* Twitter Card */}
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:url" content={canonicalUrl} />
      <meta name="twitter:title" content={title} />
      <meta name="twitter:description" content={description} />
      <meta
        name="twitter:image"
        content="https://promapper.app/og-image.png"
      />

      {/* Structured Data */}
      <script type="application/ld+json">
        {JSON.stringify({
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "WebApplication",
              "name": appName ?? title.split(" — ")[0],
              "url": canonicalUrl,
              "description": description,
              "applicationCategory": entry.applicationCategory,
              "operatingSystem": "All",
              "inLanguage": lang,
              "offers": offers.map((offer) => ({
                "@type": "Offer",
                "name": offer.name,
                "price": offer.price,
                "priceCurrency": offer.priceCurrency,
                "description": offer.description,
              })),
            },
            {
              "@type": "BreadcrumbList",
              "itemListElement": [
                {
                  "@type": "ListItem",
                  "position": 1,
                  "name": lang === "es" ? "ProMapper en Español" : "ProMapper",
                  "item": lang === "es"
                    ? "https://promapper.app/es"
                    : "https://promapper.app/",
                },
                {
                  "@type": "ListItem",
                  "position": 2,
                  "name": breadcrumbLabel,
                  "item": canonicalUrl,
                },
              ],
            },
            {
              "@type": "FAQPage",
              "mainEntity": copy.faqs.map((faq) => ({
                "@type": "Question",
                "name": faq.question,
                "acceptedAnswer": {
                  "@type": "Answer",
                  "text": faq.answer,
                },
              })),
            },
          ],
        })}
      </script>
    </Head>
  );
}
