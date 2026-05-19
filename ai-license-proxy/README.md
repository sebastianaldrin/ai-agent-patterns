# ai-license-proxy

> Part of [ai-agent-patterns](../). Extracted from [byte-agent](https://github.com/sebastianaldrin/byte-agent) and [byteagent-desktop](https://github.com/sebastianaldrin/byte-agent-desktop).

Vercel and Supabase based license and usage proxy for AI desktop or SaaS apps. Sits between your client and the LLM provider, validates a license key, meters requests, and forwards to the upstream.

Includes paid and free tiers with monthly quotas, overage credits, webhook checkout (Gumroad or Stripe), and license-key email delivery via Resend.

The proxy is the single source of truth for usage. The client just sends a key, so a patched client cannot fake usage.

## What you get

```
client  --HTTPS, X-License-Key-->  proxy  -->  OpenAI / Together / Anthropic / etc.
                                     |
                                     v
                                 Supabase (Postgres)
```

Endpoints:

* `POST /api/llm`. License gated proxy to any OpenAI compatible upstream. Counts requests and tokens, deducts an overage credit if the user is over their monthly cap.
* `GET|POST /api/validate`. Cheap "is my key still valid" check for the client.
* `GET /api/tiers`. Public tier metadata. Use it to render upgrade UIs without hardcoding limits.
* `POST /api/webhook`. Gumroad sale webhook. Mints a `BA-<uuid>` license and emails it.
* `POST /api/stripe`. Stripe checkout webhook. Same as `/api/webhook` but with signature verification.
* `GET|POST /api/credits`. Balance check plus add-credits flow.

## Setup

### 1. Supabase

Create a project. In the SQL editor run, in order:

* `config/schema.sql`. Tables, indexes, RLS, helper functions.
* `config/cron.sql`. Optional. Nightly resets and old-record cleanup.

Grab the project URL and the service role key from Settings, API.

### 2. Vercel

```bash
git clone https://github.com/sebastianaldrin/ai-agent-patterns
cd ai-agent-patterns/ai-license-proxy
cp .env.example .env
# fill in .env
npm install
vercel
```

Set the same env vars in the Vercel dashboard (Production and Preview).

### 3. Checkout provider (optional)

Two webhook handlers are included.

Gumroad: in your product, Settings, Advanced, set Ping URL to `https://<your-vercel-domain>/api/webhook`. Map permalinks to tier in `PRODUCT_MAP`.

Stripe: `npm i stripe`, then add a webhook endpoint at `https://<your-vercel-domain>/api/stripe` subscribed to `checkout.session.completed`. Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Map price ids to tier in `PRODUCT_MAP`.

Anything else (Lemon Squeezy, Polar, Paddle): duplicate `api/webhook.ts`, swap the body parsing for the provider's shape, keep the `createLicenseKey` and `sendLicenseKeyEmail` calls.

## Environment variables

| Var | Required | What it does |
|---|---|---|
| `SUPABASE_URL` | yes | Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Server side DB access |
| `LLM_PROVIDER_API_KEY` | yes | Upstream model provider key |
| `LLM_PROVIDER_BASE_URL` | | Defaults to OpenAI. Set to `https://api.together.xyz/v1` for Together, etc. |
| `LLM_PROVIDER_NAME` | | Free form label written to `usage_records.provider` |
| `INPUT_USD_PER_M`, `OUTPUT_USD_PER_M` | | Per million token cost. Used for analytics only. |
| `RESEND_API_KEY` | | If unset, the webhook logs the key instead of emailing |
| `RESEND_FROM_EMAIL` | | e.g. `"YourApp <noreply@your-app.com>"` |
| `APP_NAME` | | Used in email copy |
| `LICENSE_KEY_PREFIX` | | Default `BA`. Paid keys become `BA-<uuid>`. |
| `FREE_KEY_PREFIX` | | Default `FT`. Free keys are `FT-xxxxxxxx-xxxxxxxx`. |
| `PRODUCT_MAP` | | JSON map of checkout product id to tier name (Gumroad permalink or Stripe price id) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | | Only if using the Stripe webhook |

## Tiers

Edit `types/index.ts:SUBSCRIPTION_TIERS` to match your pricing.

```ts
export const SUBSCRIPTION_TIERS = {
  free: { tier: 'free', requests_limit: 100,  price_cents: 0,    name: 'Free', description: '...' },
  pro:  { tier: 'pro',  requests_limit: 1500, price_cents: 2500, name: 'Pro',  description: '...' },
};
```

Add a new tier and it's live immediately, no schema migration needed.

## Switching LLM providers

The default `api/llm.ts` forwards to whatever OpenAI-compatible endpoint `LLM_PROVIDER_BASE_URL` points at. Tested with Together, OpenAI and Groq.

For Anthropic (different request shape), copy `api/llm.ts` to `api/anthropic.ts`, swap the upstream fetch for the Anthropic Messages API, and translate the request body. The metering helpers in `lib/db.ts` are provider agnostic.

## Customising

Pair this with [device-trial-kit](../device-trial-kit) for free tier abuse prevention. Free keys become device bound, so reinstalling does not reset the quota.

Add more upstreams as separate routes (image generation, embeddings, transcription, etc.). They share `lib/db.ts` for metering.

## License

MIT.
