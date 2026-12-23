# Isolated WebSocket preview

This worker is separate from the existing live `isim-sehir` Worker. Its only intended target is `isim-sehir-preview` in the existing Cloudflare account. Keep `main` and its deployment unchanged until acceptance tests pass.

Build: `npm install --prefix isim-sehir && npm run build --prefix isim-sehir`

Deploy: `npx wrangler deploy --config wrangler.preview.jsonc --name isim-sehir-preview`

Acceptance on an actual iPhone:
- Open the preview on cellular data with Wi-Fi disabled, then join a room on a different network.
- Play two complete rounds, including the 15-second cutoff, voting, and matching totals.
- Switch between Wi-Fi and cellular during a round and verify reconnection, remaining time and draft answers.
- Repeat once with iPhone hosting; check sound and final screen.
- Verify AI info only with an appropriately configured backend. Never put secrets in this repository.

Do not merge or deploy production if any acceptance criterion fails. The temporary preview had inaccessible HTTP on cellular while the live address loaded; test the persistent preview before assuming an application-level handoff bug.
