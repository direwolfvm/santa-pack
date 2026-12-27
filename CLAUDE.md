# Santa Pack: notes for agents

- **Merging to `main` deploys to production** through `.github/workflows/deploy.yml` (keyless GitHub OIDC → Cloud Build → Cloud Run, health-checked). Every PR must leave the app working. The old Cloud Build trigger is disabled.
- An overhaul is under way. Read [docs/overhaul-plan.md](docs/overhaul-plan.md) before larger changes, and update its phase status when you finish one.
- Follow the operator playbooks (github.com/direwolfvm/operator): `playbooks/ci-cd-and-deployment.md`, `playbooks/authentication.md`, `playbooks/dependabot.md`. The reference app is rosemont-club.
- Run `npm run check` before committing. Run `npm run test:integration` when you touch `server/firebase/` or `server/game/`, and `npm run test:e2e` when you touch `app/`.
- The server (`server/`) serves the Vite frontend in `app/`. The Supabase app was removed on 2026-11-25.
- Code style: ESM, Node 22, JSDoc types checked by `tsc` (`strict`). Files marked `@ts-nocheck` are slated for replacement; don't add new ones.
- Never build DOM from user data with `innerHTML`. In `app/`, use `h()` from `app/src/lib/dom.js` (lint enforces this).
- [docs/guide.md](docs/guide.md) is the user guide and is also the in-app Help page (`/help.html` renders it). Update it whenever you change how the game works or what a screen says.
- Gift secrecy (present names, givers, photos) must be enforced on the server, never by hiding things in the browser. Every present read goes through `projectPresent` and every write through `presentActionError` or `photoActionError` (`server/game/rules.js`).
- Live data is in Firebase: tenant `framblywish-ys17w` (the sign-in **shared with Framblywish**, so never delete or change its accounts), Firestore database `santa-pack`. Never point tests or scripts at it; use the emulators. The self-hosted Supabase "project-b" holds a stale pre-cutover copy that nothing reads; it is free to retire. Read it only.
- Key names only in code, docs and chat. Values live in Secret Manager: `SANTA_PACK_MAILGUN_API_KEY` for the sign-in emails, and `SANTA_PACK_OPENAI_API_KEY` for the recording assistant once it's switched on.
- The recording assistant (`server/assistant/`) only chooses tools; every tool runs one of the app's own steps as the signed-in user. Tell the model only what `projectForRecorder` shows that user, under its short ids, and never give it a tool that skips those steps.
