/**
 * Canonical offer-copy / policy tests (launch audit #10, #11, #18).
 *
 * EN/ES structured offers and docs must agree with the code:
 * - no "permanent" hosted-link promises
 * - no annual audio allowance ("120 hrs/yr" etc.)
 * - no minute-denominated cloud audio claims ("60 mins/day" etc.)
 * - daily cloud audio is metered in bytes per UTC day, with On-Device Whisper
 *   overflow via 429 { use_local_whisper: true }
 * - recording ceilings are stated where long recording actually lives
 */

import { assert, assertEquals } from "./_assert.ts";
import {
  getStructuredOffers,
  getTabletopOffers,
  OFFER_POLICY,
  type OfferLang,
  RECORDING_MODE_NOTE,
  type StructuredOffer,
} from "../../utils/offerPolicy.ts";

const FORBIDDEN_OFFER_PATTERNS: Array<[string, RegExp]> = [
  ["permanent hosted-link promise", /permanent|permanente/i],
  ["annual audio allowance", /120\s*(hrs|hours|horas)/i],
  ["hour/year allowance", /(hrs|hours|horas)\s*\/\s*(yr|year|año|ano)/i],
  ["minute-per-day audio", /60\s*(mins?|minutes?)\s*\/\s*(day|día|dia)/i],
  ["hrs-per-day audio", /(mins?|minutes?)\s*\/\s*(day|día|dia)/i],
];

function assertOffersClean(
  offers: readonly StructuredOffer[],
  label: string,
): void {
  const blob = offers.map((o) =>
    `${o.name} | ${o.description} | ${o.price} ${o.priceCurrency}`
  ).join("\n");
  for (const [name, pattern] of FORBIDDEN_OFFER_PATTERNS) {
    assert(
      !pattern.test(blob),
      `${label} contains forbidden ${name}: ${blob}`,
    );
  }
}

Deno.test("EN/ES structured offers contain no unsupported claims", () => {
  for (const lang of ["en", "es"] as OfferLang[]) {
    assertOffersClean(getStructuredOffers(lang), `structured:${lang}`);
    assertOffersClean(getTabletopOffers(lang), `tabletop:${lang}`);
  }
});

Deno.test("EN/ES structured offers agree on shape, prices and tiers", () => {
  for (
    const [en, es] of [
      [getStructuredOffers("en"), getStructuredOffers("es")],
      [getTabletopOffers("en"), getTabletopOffers("es")],
    ]
  ) {
    assertEquals(en.length, es.length);
    assertEquals(en.length, 3);
    for (let i = 0; i < en.length; i++) {
      assertEquals(en[i].price, es[i].price);
      assertEquals(en[i].priceCurrency, es[i].priceCurrency);
      assert(en[i].name.trim().length > 0);
      assert(es[i].name.trim().length > 0);
      assert(en[i].description.trim().length > 0);
      assert(es[i].description.trim().length > 0);
    }
    assertEquals(
      en.map((o) => [o.price, o.priceCurrency]),
      es.map((o) => [o.price, o.priceCurrency]),
    );
  }
});

Deno.test("paid offers publish daily byte policy and 30-day hosted links", () => {
  for (const lang of ["en", "es"] as OfferLang[]) {
    const all = [...getStructuredOffers(lang), ...getTabletopOffers(lang)];
    const paid = all.filter((o) => o.price !== "0");
    for (const offer of paid) {
      assert(
        /daily|diaria/i.test(offer.description),
        `paid offer must mention daily cloud policy: ${offer.description}`,
      );
      assert(
        /30 days|30 días/i.test(offer.description),
        `paid offer must mention 30-day hosted snapshots: ${offer.description}`,
      );
    }
    const guild = getStructuredOffers(lang).find((o) => o.price === "99")!;
    assert(
      /4×|4x/i.test(guild.description),
      `Guild offer must state 4x Solo cloud allowance: ${guild.description}`,
    );
  }
  assertEquals(OFFER_POLICY.cloudAudio.guildMultiplier, 4);
  assertEquals(OFFER_POLICY.cloudAudio.lifetimeExempt, true);
  assertEquals(OFFER_POLICY.cloudAudio.byokExempt, true);
  assertEquals(OFFER_POLICY.share.hostedMaxDays, 30);
  assertEquals(OFFER_POLICY.share.publicUrlExpires, false);
});

Deno.test("recording mode note states where marathon recording lives", () => {
  assert(/60 minutes/.test(RECORDING_MODE_NOTE.en));
  assert(/75 minutes/.test(RECORDING_MODE_NOTE.en));
  assert(/4-hour/.test(RECORDING_MODE_NOTE.en));
  assert(/Add-take recorder/.test(RECORDING_MODE_NOTE.en));
  assert(/60 minutos/.test(RECORDING_MODE_NOTE.es));
  assert(/75 minutos/.test(RECORDING_MODE_NOTE.es));
  assert(/4 horas/.test(RECORDING_MODE_NOTE.es));
  assert(/grabador de tomas nuevas/.test(RECORDING_MODE_NOTE.es));
});

Deno.test("docs mirror the canonical offer policy (no stale units)", async () => {
  const costs = await Deno.readTextFile("docs/COSTS-AND-LIMITS.md");
  const modules = await Deno.readTextFile("docs/MODULES.md");
  const guide = await Deno.readTextFile("CLAUDE.md");
  const backlog = await Deno.readTextFile("BACKLOG.md");

  const forbidden: Array<[string, RegExp]> = [
    ["permanent hosted link", /permanent (share|cloud|campaign|board|link)/i],
    ["enlaces permanentes", /enlaces?\s+permanentes?/i],
    ["120 hours", /120\s*(hrs|hours|horas)/i],
    ["60 min/day", /60\s*(mins?|minutes?)\s*\/\s*(day|día)/i],
    ["10-min take cap", /10-min (single )?take/i],
    ["old minutes tiers", /\b(5|20|90)\s*min\/day/i],
    ["old env names", /FREE_AUDIO_BYTES|SOLO_AUDIO_BYTES|GUILD_AUDIO_BYTES/],
    ["removed 402 overflow", /CLOUD_AUDIO_LIMIT_REACHED|dailyMinutes/],
    ["every recording kept", /Every recording kept/i],
  ];
  for (
    const [label, text] of [
      ["COSTS-AND-LIMITS.md", costs],
      ["MODULES.md", modules],
      ["CLAUDE.md", guide],
      ["BACKLOG.md", backlog],
    ] as const
  ) {
    for (const [name, pattern] of forbidden) {
      assert(!pattern.test(text), `${label} still contains ${name}`);
    }
  }

  // Docs describe the real daily byte policy + overflow + recording ceilings.
  assert(/AUDIO_BYTES_PER_DAY/.test(costs));
  assert(/SUPPORTER_AUDIO_BYTES_PER_DAY/.test(costs));
  assert(/use_local_whisper/.test(costs));
  assert(/429/.test(costs));
  assert(/4×/.test(costs));
  assert(/60 minutes/.test(costs));
  assert(/4 hours/.test(costs));
  assert(/100 takes \/ 200 MiB/.test(modules));
  assert(/unmapped originals are never auto-evicted/i.test(modules));
  assert(/AUDIO_BYTES_PER_DAY/.test(guide));
  assert(/Add-take recorder/.test(guide));
  // iOS recovery claim stays qualified until device QA passes.
  assert(/not yet established/i.test(backlog));
});
