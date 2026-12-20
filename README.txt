FOOD LENS — Cloudflare Worker + static assets

Files:
- public/index.html (copy the supplied index.html into a folder named public)
- worker.js
- wrangler.toml

This project uses a Cloudflare Workers AI binding (AI) and a vision-capable model.
No database is used. The uploaded image is processed in memory for the request and is not written to app storage.

IMPORTANT:
1. Create a new Worker project or use a separate Worker for Food Lens. Do not overwrite your current site until you are ready.
2. Put index.html inside a folder named public.
3. Deploy with Wrangler from a development environment, OR create a Worker in the Cloudflare dashboard and configure the AI binding and static assets there.
4. In Worker Settings > Bindings, add Workers AI binding named AI.
5. Make sure the static assets directory is configured as public and the Worker is run first for /api/*.
6. The browser calls /api/analyse on the same origin.

The Worker AI model used here is @cf/meta/llama-3.2-11b-vision-instruct. Confirm availability and account entitlement in your Cloudflare dashboard before deployment; model availability and pricing/allowances can change.

No secrets or client-side API keys are required.


FIRST-TIME MODEL CONSENT:
Cloudflare's documentation says the first use of this Llama vision model requires accepting Meta's license and acceptable-use terms. We will handle that as a one-time dashboard step before the first photo analysis. If Cloudflare reports model-agreement error 5016, that is the missing consent.

COST:
Workers AI has a free allocation of 10,000 Neurons/day. Usage above this requires Workers Paid and is billed; check the current Cloudflare pricing page before increasing usage. The Llama vision model page lists its model pricing. Do not assume every photo-analysis request is free.
