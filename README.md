# Santa Pack

A family gift-exchange game at [santapack.me](https://santapack.me). Families run gift rounds in three stages:

1. **Giving**: each person picks presents for others and gives each one a "cloaked" teaser name.
2. **Guessing**: receivers see only the teaser and guess who gave it.
3. **Complete**: everything is revealed.

Built on Firebase Auth and Firestore behind a server-enforced API, following the operator playbooks. The move from Supabase (2026-11-11) is recorded in [docs/overhaul-plan.md](docs/overhaul-plan.md) and [docs/cutover.md](docs/cutover.md).

## Architecture

| Path                 | What it is                                                                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/`            | Express 5. `index.js` reads config (`config.js`) and starts the app.                                                                           |
| `server/firebase/`   | The API: Firebase Auth ID tokens verified on the server, Firestore behind deny-all rules (`firebase/firestore.rules`), photos, sign-in emails. |
| `server/game/`       | The game's rules, including gift secrecy (`rules.js`).                                                                                         |
| `app/`               | The Vite frontend, built to `dist/` and served by the server.                                                                                  |
| `tests/unit/`        | `node:test`.                                                                                                                                   |
| `tests/integration/` | The API against the Auth, Firestore and Storage emulators (needs Java 21).                                                                     |
| `tests/e2e/`         | Playwright against the built `app/` and the emulators: sign-up and a full gift round, checking the gift stays secret.                          |

## Local development

Requires Node 22.9 or newer.

```sh
cp .env.example .env   # fill in the Firebase settings, or point them at the emulators
npm install
npm run dev            # http://localhost:8080, restarts on change
```

## Checks

```sh
npm run check          # lint, format check, typecheck, unit tests
npm run test:integration  # Firebase API against the emulators (Java 21)
npm run test:e2e       # Playwright on app/ against the emulators (Java 21); run `npx playwright install chromium` once first
npm run build          # build app/ into dist/
npm run format         # apply Prettier
```

CI (`.github/workflows/ci.yml`) runs all of the above plus `npm audit`, dependency review, a Docker build and gitleaks on every pull request. CodeQL runs separately.

## Deploy

- **Live target:** Cloud Run service `santa-pack` in GCP project `hopeful-machine-466912-t2`, region `us-east4`, behind santapack.me. It runs as `santa-pack-runtime`.
- **How:** `.github/workflows/deploy.yml` runs on every push to `main`, inside the `production` environment (main only). It authenticates keylessly through GitHub OIDC (Workload Identity provider `santa-pack`), runs `cloudbuild.yaml` (build, push, `gcloud run deploy` with `deploy-env.yaml`), then checks `https://santapack.me/api/health`. **Merging to `main` deploys.** Setting the repository variable `DEPLOY_ENABLED` to anything but `true` pauses deploys.
- **Config:** public values in `deploy-env.yaml`. The server reaches Firestore and Firebase Auth through its service account. The secrets are `SANTA_PACK_MAILGUN_API_KEY` and `SANTA_PACK_OPENAI_API_KEY` (both below).
- **Firestore rules:** run `node scripts/deploy-rules.mjs --apply` after changing `firebase/firestore.rules`.
- **First admin:** run `node --env-file=.env scripts/seed-admin.mjs <email>`.
- **Re-sync someone's gifts from scratch:** `node --env-file=.env scripts/clear-gifts.mjs <email>` lists their rounds; add a round id to see what would go, then `--apply` to delete their packages in that giving round and forget the Framblywish gifts they removed.
- **Health:** `GET /api/health`.

### Shared login and Framblywish

Santa Pack uses Framblywish's Identity Platform tenant (`framblywish-ys17w`), so one account works on both sites. `santa-pack-runtime` has `identityplatform.viewer` and `santaPackSignInMailer` on that tenant.

When a manager links a family, or someone opens a linked family's giving round, the server calls `FRAMBLYWISH_URL/api/santa-pack` with that person's own ID token (`server/firebase/framblywish.js`). Framblywish answers with only that person's data: families they lead and gifts they marked. Neither app can read the other's database. Presents brought over have the id `fw-<gift id>`, so each gift lands once; removing one leaves a record in `importDismissals`.

### Present photos

Givers can add a photo of the gift and of it wrapped; receivers can add one of it unwrapped (see [docs/guide.md](docs/guide.md#photos)). They're stored in the private bucket `hopeful-machine-466912-t2-santa-pack-photos` (us-east4, public access prevention on), which only `santa-pack-runtime` can use (`roles/storage.objectUser` on the bucket). `PHOTOS_BUCKET` in `deploy-env.yaml` names it.

- The browser resizes photos to JPEG (at most 1600 px, which also strips location data) and uploads them with `PUT /api/presents/:id/photos/:kind`. The server checks the bytes are an image (JPEG, PNG or WebP, 6 MB at most).
- `GET /api/presents/:id/photos/:kind` needs the sign-in token, and serves a photo only if `projectPresent` lists it for that viewer. The browser shows it from a `blob:` URL. There are no public or long-lived photo links.
- Deleting a present, round or family deletes its photos (`families/{family}/rounds/{round}/presents/{present}/{kind}`).
- Locally and in CI, the Firebase Storage emulator stands in for the bucket.

### Sign-in emails

Password reset and email confirmation emails are written and sent by the app, from `Santa Pack <noreply@mg.santapack.me>`, and their links open `/action.html` on santapack.me. The wording is in `server/firebase/signin-mail.js`; the page is `app/src/pages/action.js`. This follows framblywish (`wish.santapack.me`), which uses the same Mailgun domain.

- Google's sign-in service still makes the one-time codes. The server asks for them with `generatePasswordResetLink` / `generateEmailVerificationLink` and keeps only the code. That needs the custom role `santaPackSignInMailer` (`firebaseauth.users.sendEmail`, `identitytoolkit.tenants.update`), granted to `santa-pack-runtime` **on the tenant only**.
- `mg.santapack.me` is a verified Mailgun sending domain (DNS at DreamHost). The key is the Secret Manager secret `SANTA_PACK_MAILGUN_API_KEY`: a Mailgun key that can only send from that domain, separate from framblywish's so either can be revoked alone. `cloudbuild.yaml` mounts it as `MAILGUN_API_KEY`; `MAILGUN_DOMAIN` and `MAIL_FROM` are in `deploy-env.yaml`.
- `POST /api/auth/reset` (no sign-in; same answer whether or not the account exists; limited per address and per IP) and `POST /api/auth/verify` (a signed-in, unconfirmed user).
- Without the Mailgun settings, `/api/config` says `ownMail: false` and the browser falls back to Google's emails, whose wording and link address can't be changed. On the emulators, emails are printed to the server log instead.

### Recording assistant

On the recording page, and on `/assistant.html`, a family manager or site admin can type what's happening ("Sarah has unwrapped a bird house") and a language model turns it into records (see [docs/guide.md](docs/guide.md#recording-by-chat)).

- `POST /api/assistant` (`server/firebase/api.js`) checks the person manages the family, then `server/assistant/assistant.js` runs the conversation. The model only chooses tools; each tool runs one of the app's own steps as that person, with the same checks as the buttons. It is told what `projectForRecorder` shows that person and no more, under made-up short ids (`p1`, `g1`), never account ids.
- The model is OpenAI's chat completions (`server/assistant/openai.js`), called with `fetch`. Settings: `OPENAI_API_KEY` (secret), `OPENAI_MODEL` (default `gpt-5.5`) and `OPENAI_BASE_URL`. Without the key the assistant is off: `/api/me` says `assistant: false` and the pages hide it.
- **Production:** the key is the Secret Manager secret `SANTA_PACK_OPENAI_API_KEY`, readable only by `santa-pack-runtime`. `cloudbuild.yaml` mounts it as `OPENAI_API_KEY` next to the Mailgun key. To switch the assistant off, take it out of `--set-secrets` and deploy.
- Limits: 200 messages an hour per person, 4,000 characters a message, and not in example families (everyone manages their own, and each message costs money).
- `scripts/assistant-eval.mjs` says about fifty realistic, messy messages to the real model on the emulators and checks what was recorded. Run it (the same way as the sample below) before changing the model, the instructions or the tools: `gpt-5.5` gets all of them, smaller models don't.
- Tests use a scripted model, so CI needs no key. For a real run on the emulators: `firebase emulators:exec --only auth,firestore,storage --project demo-santa-pack "node --env-file=.env scripts/assistant-sample.mjs"`.

The move from Supabase is recorded in [docs/cutover.md](docs/cutover.md). There is no rollback to it: the Supabase code is gone, and the data in Firebase has moved on.

## Docker

```sh
cp .env.example .env
docker compose up --build
```
