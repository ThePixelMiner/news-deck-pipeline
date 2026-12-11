# News deck pipeline

The automated news pipeline behind a regional-first news card app (Tamil Nadu: district, state, India, world).

Every 15 minutes a GitHub Actions run ("Tick"):
1. **Gathers** reports from public RSS feeds of established outlets (`db/migrations/*outlets*.sql`).
2. **Clusters** reports about the same event into stories (embeddings + pgvector).
3. **Writes** a short card in Tamil and English with an AI model, then a second AI pass **checks** every fact
   and quote against the reports. Single-source cards are labelled as such; politics and risky stories wait for a human editor.
4. **Publishes** static JSON (decks, topic rings, cards) to object storage, which the app reads directly.

Every card links back to its sources, and the outlet's own preview photo is credited to the outlet.

Keys live only in this repo's Actions secrets: `GEMINI_API_KEY`, `DATABASE_URL`, `R2_ACCOUNT_ID`,
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (optional `OPENROUTER_API_KEY`).

Workflows: **Tick** (every 15 min), **Migrate database**, **Probe feeds**, **Check services** (manual).
