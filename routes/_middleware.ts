import { FreshContext } from "$fresh/server.ts";

/**
 * Perimeter guard & security headers on every response:
 *  - HTTP -> HTTPS 301 redirect behind Cloudflare Tunnel
 *  - Instant 404 on exploit/probe paths (zero SSR/KV cost)
 *  - Gold-tier search/social/citation allowlist FIRST, hard 403 on scrapers/scanners
 *  - HSTS, Referrer-Policy, X-Frame-Options: SAMEORIGIN (needed by ColorLab),
 *    X-Content-Type-Options, Permissions-Policy, and X-Robots-Tag on private routes
 */
export const LEGACY_VERTICAL_REDIRECTS: Readonly<Record<string, string>> = {
  "/brainstorming": "/for/brainstorming",
  "/care": "/for/care",
  "/clients": "/for/clients",
  "/dnd": "/for/dnd",
  "/meetings": "/for/meetings",
  "/research": "/for/research",
  "/schools": "/for/schools",
  "/clientes": "/es/clientes",
  "/consultas": "/es/consultas",
  "/escuelas": "/es/escuelas",
  "/ideas": "/es/ideas",
  "/investigacion": "/es/investigacion",
  "/juntas": "/es/juntas",
  "/rol": "/es/rol",
};

const GOOD_BOT_RE =
  /googlebot|google-inspectiontool|storebot-google|bingbot|msnbot|applebot(?!-extended)|duckduckbot|kagi|teclis|marginalia|qwant|mojeek|seznam|naver|yeti|brave|yandexbot|facebookexternalhit|facebot|meta-externalfetcher|twitterbot|discordbot|slackbot|telegrambot|whatsapp|linkedinbot|pinterest|redditbot|bluesky|cardyb|mastodon|pleroma|misskey|signal|embedly|iframely|oembed|skypeuripreview|snapchat|bingpreview|vkshare|oai-searchbot|chatgpt-user|perplexitybot|perplexity-user|claude-searchbot|claude-user|duckassistbot|mistralai-user|indexnow|chrome-lighthouse|pagespeed|playwright|curl|square|stripe/i;

const BAD_BOT_RE =
  /gptbot|claudebot|anthropic-ai|claude-web|ccbot|bytespider|google-extended|applebot-extended|meta-externalagent|facebookbot|amazonbot|amzn-searchbot|diffbot|omgili|cohere-ai|cohere-training-data-crawler|mistralai-training|youbot|ai2bot|imagesiftbot|webzio|timpibot|kangaroo bot|pangubot|img2dataset|kimibot|awariobot|awariosmartbot|awariorssbot|velenpublicwebcrawler|turnitinbot|magpie-crawler|ahrefsbot|ahrefssiteaudit|semrushbot|mj12bot|dotbot|blexbot|dataforseobot|serpstatbot|barkrowler|seekportbot|zoominfobot|mauibot|megaindex|petalbot|baiduspider|sogou|yisouspider|rogerbot|seobilitybot|httrack|webcopier|sitesnagger|teleport|webzip|webstripper|scrapy|zgrab|masscan|nuclei|nikto|sqlmap|wpscan|dirbuster|gobuster|feroxbuster|ffuf|acunetix|nessus|openvas|nmap|censys|shodan|l9explore|l9tcpid/i;

const PROBE_PATH_RE =
  /^\/(?:wp-admin|wp-login|wp-content|wp-includes|xmlrpc\.php|wp-json|wordpress|phpmyadmin|pma|adminer|cgi-bin|boaform|vendor\/phpunit|actuator|solr|telescope|elfinder|fckeditor|\.(?:env|git|svn|hg|aws|ssh|htaccess|htpasswd|ds_store))|\.(?:php|phtml|asp|aspx|jsp|jspx|cgi|sql|bak|old|orig|swp)$/i;

export async function handler(req: Request, ctx: FreshContext) {
  const url = new URL(req.url);
  const path = url.pathname;
  const host = (req.headers.get("host") ?? url.host).toLowerCase();
  const isLocal = host.startsWith("127.0.0.1") || host.startsWith("localhost");

  if (!isLocal && req.headers.get("x-forwarded-proto") === "http") {
    const targetHost = host.startsWith("www.") ? host.slice(4) : host;
    return new Response(null, {
      status: 301,
      headers: {
        Location: `https://${targetHost}${path}${url.search}`,
        "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
      },
    });
  }

  if (PROBE_PATH_RE.test(path)) {
    return new Response("Not Found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=86400",
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  }

  if (
    path !== "/robots.txt" &&
    path !== "/sitemap.xml" &&
    !path.startsWith("/.well-known/") &&
    !path.includes("/webhook")
  ) {
    const ua = req.headers.get("user-agent") ?? "";
    if (ua && !GOOD_BOT_RE.test(ua) && BAD_BOT_RE.test(ua)) {
      return new Response("Forbidden", {
        status: 403,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "private, no-store",
          "Vary": "User-Agent",
          "X-Robots-Tag": "noindex, nofollow",
        },
      });
    }
  }

  const normalizedPath = path.length > 1 && path.endsWith("/")
    ? path.slice(0, -1)
    : path;
  const redirectTarget = req.method === "GET" || req.method === "HEAD"
    ? LEGACY_VERTICAL_REDIRECTS[normalizedPath]
    : undefined;

  const resp = redirectTarget
    ? new Response(null, {
      status: 301,
      headers: { Location: redirectTarget },
    })
    : await ctx.next();

  resp.headers.set(
    "Strict-Transport-Security",
    "max-age=31536000; includeSubDomains",
  );
  resp.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  resp.headers.set("X-Frame-Options", "SAMEORIGIN");
  resp.headers.set("X-Content-Type-Options", "nosniff");
  resp.headers.set(
    "Permissions-Policy",
    "microphone=(self), camera=(), geolocation=(), payment=(), usb=()",
  );

  if (
    path === "/shared" ||
    path.startsWith("/shared/") ||
    path.startsWith("/live/") ||
    path.startsWith("/dev/") ||
    path.startsWith("/api/") ||
    path === "/version.json" ||
    path === "/demo" ||
    path === "/example"
  ) {
    resp.headers.set("X-Robots-Tag", "noindex, nofollow");
  }

  return resp;
}
