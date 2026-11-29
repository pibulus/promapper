/**
 * Guard: the FOUC script in _app.tsx restores BOTH curated named themes and
 * SHUFFLE rolls before first paint, and enforces the current schema version
 * across both so stale pre-upgrade cached vars never replay.
 */

import { assertEquals } from "./_assert.ts";
import { SHUFFLE_SCHEMA_VERSION } from "../theme/themeEngine.ts";

const appSource = await Deno.readTextFile(
  new URL("../../routes/_app.tsx", import.meta.url),
);

Deno.test("FOUC script restores SHUFFLE and curated themes from localStorage", () => {
  assertEquals(
    appSource.includes('"SHUFFLE"'),
    true,
    "FOUC script must handle SHUFFLE theme name",
  );
  assertEquals(
    appSource.includes("custom.vars"),
    true,
    "FOUC script must apply saved vars from custom.vars",
  );
  assertEquals(
    appSource.includes("parsed.vars"),
    true,
    "FOUC script must apply saved vars for named themes",
  );
});

Deno.test("FOUC script checks the current schema version before applying any cached vars", () => {
  const versionCheck = `parsed.v!==${SHUFFLE_SCHEMA_VERSION}`;
  const versionIdx = appSource.indexOf(versionCheck);
  const shuffleIdx = appSource.indexOf('parsed.name==="SHUFFLE"');
  assertEquals(
    versionIdx !== -1,
    true,
    `FOUC script must check v===${SHUFFLE_SCHEMA_VERSION} (bump both together)`,
  );
  assertEquals(
    versionIdx < shuffleIdx,
    true,
    "FOUC script must gate both named themes and SHUFFLE behind schema version",
  );
});
