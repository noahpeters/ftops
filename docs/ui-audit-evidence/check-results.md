# Verification receipt

The recovered implementation was reconciled with FTOPS main at `94d5d18`.
The integrations panel retains the landed Quo SMS mappings and the customer
detail fixture follows the landed SMS settings contract.

- `npm run verify` passed with the local Cloudflare emulator. The API had 74 unit, 99 integration and 14 routing passes. Webhooks and email each passed four tests. UI formatting, lint and both TypeScript projects passed. Migration checks passed.
- The UI production client and server builds passed.
- The source audit parsed 86 TypeScript modules and resolved 63 TSX entries.
- Chromium exercised 22 routes at both 1440px and 390px against the built app served by the local Cloudflare Worker. It verified 22 additional routing, mutation, state and access checks using synthetic API responses.
- Axe reported the shared Status filter accessible-name issue at both widths. The raw findings are in `browser-results.json`. See the main audit for the upstream fix and the limits of fixture-based verification.

To repeat the browser audit, build the UI, then use `node tools/run-ui-browser-audit.cjs` with Playwright, axe and Chromium installed as documented in the harness.
