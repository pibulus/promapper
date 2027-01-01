// Fail-open server client for the SoftStack Edge Stamp Ledger.
// Protocol & Web Crypto HMAC logic live in vendored `utils/softstack-passport/ledger.js`.

import { createStampLedgerClient } from "../utils/softstack-passport/ledger.js";

function getLedgerSecret(): string {
  return Deno.env.get("SOFTSTACK_PASSPORT_SECRET")?.trim() || "";
}

export interface GrantStampOptions {
  codeHash: string;
  app?: string;
  fallbackStamps?: string[];
  secret?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface MoveStampOptions {
  fromCodeHash?: string;
  toCodeHash: string;
  app?: string;
  fallbackStamps?: string[];
  secret?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface ReadStampOptions {
  codeHash: string;
  app?: string;
  secret?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

const ledger = createStampLedgerClient({
  app: "promapper",
  getSecret: getLedgerSecret,
  getEnvUrl: () => Deno.env.get("PASSPORT_STAMPS_URL") || "",
  isDisabled: () =>
    !getLedgerSecret() ||
    Deno.env.get("PROMAPPER_DISABLE_STAMP_LEDGER") === "1",
});

export const grantPassportStamp = ledger.grant as (
  opts: GrantStampOptions,
) => Promise<string[]>;
export interface MoveStampResult {
  stamps: string[];
  completed: boolean;
  pending: boolean;
  pendingMoves: Array<{ app: string; fromId: string }>;
}

export const movePassportStamp = ledger.move as (
  opts: MoveStampOptions,
) => Promise<string[]>;
export const movePassportStampDetailed = ledger.moveDetailed as (
  opts: MoveStampOptions,
) => Promise<MoveStampResult>;
export const readPassportStamps = ledger.read as (
  opts: ReadStampOptions,
) => Promise<string[]>;
