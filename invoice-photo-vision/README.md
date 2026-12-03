# Invoice Vision pilot — 03 Dec 2026

Isolated service-role-only recognition endpoint. Existing Telegram private forwarding, 150-photo collection, duplicate ID filtering, manual confirmation and ten-image delivery remain unchanged.

Required secrets in Supabase Edge Functions Secrets: OPENAI_API_KEY and BB_INVOICE_VISION_ENABLED=true. Set only when ready for a controlled paid pilot. The API project needs funded billing. Never paste keys into chat or commit them. Model: gpt-5.4-mini, high-detail original photo, structured metadata and corner proposal; no image generation. store:false, bounded input and output. Caller must be server-side, use existing queue ID, and must not loop or retry ambiguous provider requests. The status action returns presence booleans, never secrets. Analyze action returns proposal and usage only. No approval, database write, image correction, persistent queue, cross-batch matching, or delivery. Do not claim no-review automation is enabled; these are next integration steps after credential and pilot verification. A real photo may contain customer names/QR/signatures despite prompt exclusions; authorization and data-handling review required before activating.

Mock validation checks: 10. No paid API calls made; actual provider and photo quality not tested.
