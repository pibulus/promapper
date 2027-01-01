// ProMapper is a first-class SoftStack Passport v2 stamp. This pins the shared
// Phrase-First vectors, the rendered v2 card, the vendored hashes, the pinned
// manifest SHA-256, and the committed static card.css.

import { assertEquals } from "./_assert.ts";
import {
  cardSeedFor,
  codeInput,
  deriveLegacyPhrase,
  formatCode,
  generateMemberIdentity,
  getSyncRoomId,
  idInput,
  normalizeCode,
  normalizeStamps,
  parseFourWordPasskey,
  PASSPHRASE_ENTROPY_BITS,
  phraseFromHash,
  phraseInput,
  PREVIEW_PHRASE,
  PREVIEW_SEED,
  renderMembershipCard,
  selectSkin,
  stampsFor,
  WORDS,
} from "../../utils/softstack-passport/index.js";

const EXPECTED_MANIFEST_SHA256 =
  "09f44f233928e9ea59e1d6cc73b098f69e718cb2fbd4f947368bd46756ce4c7c";

const vectors = JSON.parse(
  await Deno.readTextFile(
    new URL(
      "../../utils/softstack-passport/test-vectors.json",
      import.meta.url,
    ),
  ),
);
const manifestBytes = await Deno.readFile(
  new URL("../../utils/softstack-passport/manifest.json", import.meta.url),
);
const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));

const encoder = new TextEncoder();
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

async function hmacHex(value: string, secret: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, encoder.encode(value)),
    ),
  );
}

async function sha256(value: Uint8Array) {
  const data = value.buffer.slice(
    value.byteOffset,
    value.byteOffset + value.byteLength,
  ) as ArrayBuffer;
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
}

Deno.test("Passport: bank entropy >= 44 bits (4,096 curated words = 48 bits)", () => {
  assertEquals(WORDS.length, 4096);
  assertEquals(new Set(WORDS).size, 4096);
  assertEquals(PASSPHRASE_ENTROPY_BITS >= 44, true);
  assertEquals(PASSPHRASE_ENTROPY_BITS, 48);
});

Deno.test("Passport: ProMapper shares Phrase-First vector identity, skin, and internal SS- ID", async () => {
  const phraseDigest = await hmacHex(phraseInput(vectors.seed), vectors.secret);
  const phrase = phraseFromHash(phraseDigest);
  assertEquals(phrase, vectors.phrase);

  const digest = await hmacHex(codeInput(phrase), vectors.secret);
  const code = formatCode(digest.slice(0, 12));
  assertEquals(code, vectors.code);
  assertEquals(normalizeCode(`  ${code.toLowerCase()}  `), vectors.code);

  const vaultHash = await sha256(encoder.encode(idInput(code)));
  assertEquals(vaultHash, vectors.vaultHash);

  const cardSeed = cardSeedFor(phrase);
  assertEquals(cardSeed, vectors.cardSeed);
  assertEquals(getSyncRoomId(phrase), vectors.syncRoomId);

  const identity = generateMemberIdentity(vaultHash, code, { phrase });
  assertEquals(identity.name, vectors.identity.name);
  assertEquals(identity.phrase, vectors.identity.phrase);
  assertEquals(identity.cardSeed, vectors.cardSeed);

  const skin = selectSkin(cardSeed);
  assertEquals(skin.name, vectors.card.skin);
  assertEquals(skin.palette.name, vectors.card.palette);
  assertEquals(skin.choices, vectors.card.choices);

  // Legacy helper still resolves deterministically when no phrase exists
  const legacyIdentity = generateMemberIdentity(
    vectors.legacy.vaultHash,
    vectors.legacy.code,
  );
  assertEquals(legacyIdentity.name, vectors.legacy.name);
  assertEquals(
    deriveLegacyPhrase(vectors.legacy.vaultHash),
    vectors.legacy.phrase,
  );

  // Phrase with one wrong word fails cleanly in < 50ms
  const t0 = performance.now();
  assertEquals(parseFourWordPasskey(vectors.phrase)?.phrase, vectors.phrase);
  assertEquals(
    parseFourWordPasskey("umbra-scanner-amplify-notawordinbank"),
    null,
  );
  assertEquals(performance.now() - t0 < 50, true);
});

Deno.test("Passport: ProMapper is a first-class stamp", () => {
  assertEquals(vectors.apps.includes("promapper"), true);
  assertEquals(stampsFor("promapper"), ["promapper"]);
  assertEquals(stampsFor("talktype", "promapper"), ["talktype", "promapper"]);
  assertEquals(normalizeStamps(["pro-mapper", "promapper"]), ["promapper"]);
});

Deno.test("Passport: v2 card renders zero-QR preview and 3D-flippable unlocked ProMapper card", () => {
  assertEquals(PREVIEW_PHRASE, vectors.preview.phrase);
  assertEquals(PREVIEW_SEED, vectors.preview.seed);
  const previewHtml = renderMembershipCard({
    identity: generateMemberIdentity("", "", { phrase: PREVIEW_PHRASE }),
    skin: selectSkin(PREVIEW_SEED),
    appName: "ProMapper",
    appSlug: "promapper",
    isPreview: true,
    qrImageUrl: "data:image/png;base64,SHOULD_NOT_RENDER",
  });
  assertEquals(previewHtml.includes("is-preview"), true);
  assertEquals(previewHtml.includes("Sample card · Shuffle look"), true);
  assertEquals(previewHtml.includes("SHOULD_NOT_RENDER"), false);
  assertEquals(previewHtml.includes("passport-flip-btn"), false);
  assertEquals(previewHtml.includes("passport-card-back"), false);

  const identity = generateMemberIdentity("", vectors.code, {
    phrase: vectors.phrase,
  });
  const skin = selectSkin(vectors.cardSeed);
  const html = renderMembershipCard({
    identity,
    skin,
    appName: "ProMapper",
    appSlug: "promapper",
    qrImageUrl: "data:image/png;base64,AAAA",
    termLabel: "GOOD TIL DEC 2027",
    statusLabel: "PRO PASS",
    stamps: ["promapper"],
  });

  assertEquals(html.includes('data-passport-flip="front"'), true);
  assertEquals(html.includes('role="group"'), true);
  assertEquals(html.includes('role="button"'), false);
  assertEquals(html.includes('data-passport-name="Misty Ibis"'), true);
  assertEquals(html.includes(vectors.phrase), false);
  assertEquals(html.includes("data-passport-pair-toggle"), true);
  assertEquals(html.includes("GOOD TIL DEC 2027 · PRO PASS"), true);
  assertEquals(html.includes("passport-emv-chip"), true);
  assertEquals(
    html.includes('aria-hidden="true" inert data-passport-card-back'),
    true,
  );
  assertEquals(html.includes("data:image/png;base64,AAAA"), false);
  assertEquals(html.includes('data-stamp="promapper"'), true);
  assertEquals(html.includes('data-stamp="ziplist"'), false);
  assertEquals(html.includes("SS-FA39"), false);
  assertEquals(html.includes("•••••"), false);
});

Deno.test("Passport: vendored files, pinned manifest hash, and static card.css match", async () => {
  assertEquals(await sha256(manifestBytes), EXPECTED_MANIFEST_SHA256);
  for (const [file, expected] of Object.entries(manifest.files)) {
    const bytes = await Deno.readFile(
      new URL(`../../utils/softstack-passport/${file}`, import.meta.url),
    );
    assertEquals(await sha256(bytes), expected, `${file} drifted`);
  }
  const vendored = await Deno.readFile(
    new URL("../../utils/softstack-passport/card.css", import.meta.url),
  );
  const served = await Deno.readFile(
    new URL("../../static/passport-card.css", import.meta.url),
  );
  assertEquals(await sha256(served), await sha256(vendored));
});
