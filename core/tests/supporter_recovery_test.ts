// Supporter checkout durability + recovery helpers test suite.

import { assertEquals } from "./_assert.ts";
import {
  checkoutSupportReference,
  clearCheckoutRecovery,
  clearPendingCheckout,
  clearSupporterPass,
  getCheckoutRecovery,
  getPendingCheckout,
  getPendingCheckoutClaim,
  getSessionSupporterPass,
  getSupporterPass,
  setCheckoutRecovery,
  setPendingCheckout,
  setSupporterPass,
} from "../../utils/supporter-pass.ts";

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });
}

function restoreGlobal(name: string, descriptor?: PropertyDescriptor) {
  if (descriptor) {
    Object.defineProperty(globalThis, name, descriptor);
  } else {
    delete (globalThis as Record<string, unknown>)[name];
  }
}

function makeStorage(map: Map<string, string>, overrides: Partial<{
  setItem: (k: string, v: string) => void;
  getItem: (k: string) => string | null;
  removeItem: (k: string) => void;
}> = {}) {
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    ...overrides,
  };
}

function makePass(tier: string, expOffsetSeconds = 3600): string {
  const payload = btoa(
    JSON.stringify({
      plan: tier,
      tier,
      exp: Math.floor(Date.now() / 1000) + expOffsetSeconds,
      code: "SS-TEST-0000-0000",
      name: "Test Ibis",
      phrase: "amber-harbor-velvet-lantern",
    }),
  ).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `header.${payload}.signature`;
}

function withBrowserGlobals(fn: () => void) {
  const prevLS = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
  try {
    fn();
  } finally {
    restoreGlobal("localStorage", prevLS);
    restoreGlobal("document", prevDoc);
  }
}

Deno.test("setSupporterPass confirms durable localStorage read-back before reporting success", () => {
  withBrowserGlobals(() => {
    const map = new Map<string, string>();
    setGlobal("localStorage", makeStorage(map));
    const doc = { cookie: "" };
    setGlobal("document", doc);
    const pass = makePass("guild");

    assertEquals(setSupporterPass(pass), true);
    assertEquals(map.get("pm_supporter_pass"), pass);
    assertEquals(getSupporterPass(), pass);
    assertEquals(getSessionSupporterPass(), pass);
    assertEquals(doc.cookie.includes("pm_supporter_pass="), true);
  });
});

Deno.test("setSupporterPass returns false on quota failure even though the session cookie is set", () => {
  withBrowserGlobals(() => {
    const map = new Map<string, string>();
    setGlobal(
      "localStorage",
      makeStorage(map, {
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      }),
    );
    const doc = { cookie: "" };
    setGlobal("document", doc);
    const pass = makePass("supporter");

    assertEquals(setSupporterPass(pass), false);
    assertEquals(getSupporterPass(), null);
    assertEquals(getSessionSupporterPass(), pass);
    assertEquals(doc.cookie.includes("pm_supporter_pass="), true);
  });
});

Deno.test("setSupporterPass returns false when the write silently fails read-back", () => {
  withBrowserGlobals(() => {
    const map = new Map<string, string>();
    setGlobal("localStorage", makeStorage(map, { setItem: () => {} }));
    const doc = { cookie: "" };
    setGlobal("document", doc);
    const pass = makePass("supporter");

    assertEquals(setSupporterPass(pass), false);
    assertEquals(getSupporterPass(), null);
    assertEquals(getSessionSupporterPass(), pass);
  });
});

Deno.test("setPendingCheckout returns true only after both pending id and claim token read back", () => {
  withBrowserGlobals(() => {
    const map = new Map<string, string>();
    setGlobal("localStorage", makeStorage(map));

    assertEquals(setPendingCheckout("checkout-1", "claim-secret-1"), true);
    assertEquals(getPendingCheckout(), "checkout-1");
    assertEquals(getPendingCheckoutClaim("checkout-1"), "claim-secret-1");
    clearPendingCheckout();
    assertEquals(getPendingCheckout(), null);
    assertEquals(getPendingCheckoutClaim("checkout-1"), null);
  });
});

Deno.test("setPendingCheckout fails when pending id or claim token cannot be written/read back", () => {
  withBrowserGlobals(() => {
    setGlobal(
      "localStorage",
      makeStorage(new Map(), {
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      }),
    );
    assertEquals(setPendingCheckout("checkout-1", "claim-1"), false);

    // Pending id saves, but the claim token throws.
    const claimFailMap = new Map<string, string>();
    setGlobal(
      "localStorage",
      makeStorage(claimFailMap, {
        setItem: (k, v) => {
          if (k === "pm_pending_checkout_claim") {
            throw new Error("QuotaExceededError");
          }
          claimFailMap.set(k, v);
        },
      }),
    );
    assertEquals(setPendingCheckout("checkout-2", "claim-2"), false);

    // Read-back mismatch on the claim token also fails.
    const mismatchMap = new Map<string, string>();
    setGlobal(
      "localStorage",
      makeStorage(mismatchMap, {
        setItem: (k, v) => {
          if (k === "pm_pending_checkout_claim") return;
          mismatchMap.set(k, v);
        },
      }),
    );
    assertEquals(setPendingCheckout("checkout-3", "claim-3"), false);
  });
});

Deno.test("checkout recovery state persists only a nonsecret support reference and clears", () => {
  withBrowserGlobals(() => {
    const map = new Map<string, string>();
    setGlobal("localStorage", makeStorage(map));

    assertEquals(
      setCheckoutRecovery({
        checkoutId: "checkout-paid-1",
        status: "paid_card_pending",
        sessionApplied: true,
      }),
      true,
    );
    const stored = getCheckoutRecovery();
    assertEquals(stored?.checkoutId, "checkout-paid-1");
    assertEquals(stored?.status, "paid_card_pending");
    assertEquals(stored?.sessionApplied, true);

    const raw = map.get("pm_checkout_recovery") || "";
    assertEquals(raw.includes("claimToken"), false);
    assertEquals(raw.includes("claim-secret"), false);
    assertEquals(
      checkoutSupportReference(" checkout-paid-1 "),
      "checkout-paid-1",
    );

    clearCheckoutRecovery();
    assertEquals(getCheckoutRecovery(), null);
  });
});

Deno.test("clearSupporterPass clears storage and cookie", () => {
  withBrowserGlobals(() => {
    const map = new Map<string, string>();
    setGlobal("localStorage", makeStorage(map));
    const doc = { cookie: "" };
    setGlobal("document", doc);
    const pass = makePass("supporter");
    setSupporterPass(pass);

    clearSupporterPass();
    assertEquals(getSupporterPass(), null);
    assertEquals(map.has("pm_supporter_pass"), false);
  });
});
