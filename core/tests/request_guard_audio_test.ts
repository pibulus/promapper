/**
 * Free/supporter cloud audio budget overflow must advertise local rescue
 * (launch audit #12): a 429 carries `use_local_whisper: true` and a message
 * saying local transcription is available.
 */

import { assert, assertEquals } from "./_assert.ts";

Deno.env.set("DENO_KV_PATH", ":memory:");
Deno.env.set("ALLOWED_ORIGINS", "http://localhost:8003,https://promapper.app");
Deno.env.set("API_RATE_LIMIT", "0");
Deno.env.delete("API_AUTH_TOKEN");

const { guardAudioBudget } = await import(
  "../../services/requestGuard.ts"
);

const ENV_KEYS = ["AUDIO_BYTES_PER_DAY", "SUPPORTER_AUDIO_BYTES_PER_DAY"];

async function withAudioEnv(
  values: Record<string, string>,
  fn: () => Promise<void>,
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) previous.set(key, Deno.env.get(key));
  for (const [key, value] of Object.entries(values)) Deno.env.set(key, value);
  try {
    await fn();
  } finally {
    for (const key of ENV_KEYS) {
      const old = previous.get(key);
      if (old === undefined) Deno.env.delete(key);
      else Deno.env.set(key, old);
    }
  }
}

function audioReq(ip: string, pass?: string): Request {
  const headers = new Headers({ "x-forwarded-for": ip });
  if (pass) headers.set("x-promapper-pass", pass);
  return new Request("https://promapper.app/api/process", {
    method: "POST",
    headers,
  });
}

Deno.test("free cloud audio exhaustion returns 429 with local-whisper flag", async () => {
  await withAudioEnv(
    { AUDIO_BYTES_PER_DAY: "100", SUPPORTER_AUDIO_BYTES_PER_DAY: "0" },
    async () => {
      const ip = "203.0.113.180";
      assertEquals(await guardAudioBudget(audioReq(ip), 60), null);
      const blocked = await guardAudioBudget(audioReq(ip), 60);
      assertEquals(blocked?.status, 429);
      const body = await blocked!.json();
      assertEquals(body.use_local_whisper, true);
      assert(/local/i.test(body.error));
      assert(/whisper/i.test(body.error));
    },
  );
});

Deno.test("supporter cloud audio exhaustion also advertises local rescue", async () => {
  await withAudioEnv(
    { AUDIO_BYTES_PER_DAY: "100", SUPPORTER_AUDIO_BYTES_PER_DAY: "100" },
    async () => {
      const { signSupporterPass } = await import(
        "../../services/supporterPass.ts"
      );
      const pass = await signSupporterPass({
        checkoutId: "audio-budget-supporter-1",
        tier: "supporter",
      });
      const ip = "203.0.113.181";
      // Solo limit = 100 bytes; first call spends it, second overflows.
      assertEquals(await guardAudioBudget(audioReq(ip, pass), 60), null);
      const blocked = await guardAudioBudget(audioReq(ip, pass), 60);
      assertEquals(blocked?.status, 429);
      const body = await blocked!.json();
      assertEquals(body.use_local_whisper, true);
    },
  );
});

Deno.test("guild tier gets 4x the supporter daily byte allowance", async () => {
  await withAudioEnv(
    { AUDIO_BYTES_PER_DAY: "100", SUPPORTER_AUDIO_BYTES_PER_DAY: "100" },
    async () => {
      const { signSupporterPass } = await import(
        "../../services/supporterPass.ts"
      );
      const guild = await signSupporterPass({
        checkoutId: "audio-budget-guild-1",
        tier: "guild",
      });
      const ip = "203.0.113.182";
      // Guild limit = 400 bytes: four 100-byte calls pass, fifth overflows.
      for (let i = 0; i < 4; i++) {
        assertEquals(await guardAudioBudget(audioReq(ip, guild), 100), null);
      }
      const blocked = await guardAudioBudget(audioReq(ip, guild), 100);
      assertEquals(blocked?.status, 429);
      assertEquals((await blocked!.json()).use_local_whisper, true);
    },
  );
});
