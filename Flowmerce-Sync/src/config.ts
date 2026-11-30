/* What the backend needs, by name. Secrets live in Firebase Secret Manager (firebase functions:secrets:set NAME) and
 * reach the code as environment variables — never in the code, never in GitHub.
 *
 * Shopify access, in this order (auth.ts):
 *   1. the store's own Flowmerce Shopify app (Dev Dashboard) — ONE APP PER STORE (the stores are in different
 *      organisations): FLOWMERCE_RBP_CLIENT_ID / _SECRET and FLOWMERCE_CPC_CLIENT_ID / _SECRET, each exchanged for
 *      that store's token (~24 h) by the client-credentials grant.
 *   2. fallback: Sellora's store tokens (SHOPIFY_TOKEN / CPC_SHOPIFY_TOKEN), so nothing stops if the app cannot log in.
 * The store addresses come from Sellora's SHOPIFY_STORE / CPC_SHOPIFY_STORE. */

export const STORES = ['RBP', 'CPC'] as const;
export type StoreCode = typeof STORES[number];

export const SECRET_NAMES = [
  'SUPABASE_SERVICE_KEY',                              // shared with sellora-live and rone-capture
  'SHOPIFY_STORE', 'SHOPIFY_TOKEN',                    // Ridhi (RBP) — Sellora's names, no prefix
  'CPC_SHOPIFY_STORE', 'CPC_SHOPIFY_TOKEN',            // Cotton Print Club
  'SHOPIFY_WEBHOOK_SECRET_RBP', 'SHOPIFY_WEBHOOK_SECRET_CPC',   // each store's own webhook signing key
  'FLOWMERCE_RBP_CLIENT_ID', 'FLOWMERCE_RBP_CLIENT_SECRET',     // the Ridhi store's Flowmerce app (24 Nov 2026)
  'FLOWMERCE_CPC_CLIENT_ID', 'FLOWMERCE_CPC_CLIENT_SECRET',     // the CPC store's Flowmerce app
  'SP_CLIENT_ID', 'SP_CLIENT_SECRET', 'SP_REFRESH_TOKEN',        // Amazon login, Ridhi — Sellora's names (already in Secret Manager)
  'CPC_CLIENT_ID', 'CPC_CLIENT_SECRET', 'CPC_REFRESH_TOKEN',     // Amazon login, CPC
] as const;

/** The store's Amazon login: Ridhi (RBP) = SP_*, CPC = CPC_*. null when not set. */
export function amazonCred(env: Env, code: StoreCode): { clientId: string; clientSecret: string; refreshToken: string } | null {
  const p = code === 'RBP' ? 'SP_' : 'CPC_';
  const clientId = env(p + 'CLIENT_ID'), clientSecret = env(p + 'CLIENT_SECRET'), refreshToken = env(p + 'REFRESH_TOKEN');
  return clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null;
}

/** The ERP data project (Mumbai). SUPABASE_URL in the environment points the backend at a test project instead. */
export const SUPABASE_URL = 'https://xkpktnsdmpkwaingvdbd.supabase.co';
export const SHOPIFY_API_VERSION = '2025-10';
/** Where Shopify sends this app's webhooks (flowmerceShopifyWebhook). WEBHOOK_URL in the environment overrides it. */
export const WEBHOOK_URL = 'https://asia-south1-price-research-48ff3.cloudfunctions.net/flowmerceShopifyWebhook';

export type Env = (name: string) => string;

/** Read from the environment; "none", "-" and blanks count as not set. */
export const processEnv: Env = name => {
  const v = String(process.env[name] || '').trim();
  return /^(none|-|n\/a)$/i.test(v) ? '' : v;
};

/** "mystore.myshopify.com" from whatever was saved (also the admin.shopify.com/store/<handle> form). */
export function storeHost(s: string): string {
  s = String(s || '').trim().replace(/^https?:\/\//, '');
  const m = s.match(/admin\.shopify\.com\/store\/([^/?#]+)/i);
  if (m) return (m[1] + '.myshopify.com').toLowerCase();
  s = s.replace(/\/.*$/, '');
  if (!s) return '';
  return (s.includes('.myshopify.com') ? s : s + '.myshopify.com').toLowerCase();
}

export interface AppCred { clientId: string; clientSecret: string }

/** What we know about a store before logging in. */
export interface StoreBase {
  code: StoreCode;
  host: string;
  storeToken: string;          // Sellora's token — the fallback
  webhookSecrets: string[];    // every key a genuine webhook may be signed with (store key, app secret)
}

/** A store we can talk to: the token that will actually be used, and where it came from. */
export interface ShopCred {
  code: StoreCode;
  host: string;
  token: string;
  via: 'app' | 'store_token';
  webhookSecrets: string[];
}

/** The store's own Flowmerce app (each store has its own app). */
export function appCred(env: Env, code: StoreCode): AppCred | null {
  const clientId = env(`FLOWMERCE_${code}_CLIENT_ID`), clientSecret = env(`FLOWMERCE_${code}_CLIENT_SECRET`);
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function storeBase(env: Env, code: StoreCode): StoreBase | null {
  const p = code === 'CPC' ? 'CPC_' : '';
  const host = storeHost(env(p + 'SHOPIFY_STORE'));
  if (!host) return null;
  const storeToken = env(p + 'SHOPIFY_TOKEN');
  if (storeToken.startsWith('shpss_')) throw new Error(`${code}: the Shopify token is the app's SECRET (shpss_…), not an Admin API access token (shpat_…)`);
  const app = appCred(env, code);
  const webhookSecrets = [env('SHOPIFY_WEBHOOK_SECRET_' + code), app?.clientSecret || ''].filter(Boolean);
  return { code, host, storeToken, webhookSecrets: [...new Set(webhookSecrets)] };
}
