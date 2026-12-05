import express from 'express';
import { fileURLToPath } from 'node:url';
import { errorHandler, noStore } from '../http.js';
import { PHOTO_TYPES, requireSameOriginJson, securityHeaders } from '../security.js';
import { MAX_PHOTO_BYTES } from './photos.js';
import { SAMPLE_PHOTOS } from '../sample/family.js';
import { createApi } from './api.js';
import { createAuth } from './auth.js';
import { createAuthMailApi } from './auth-mail-api.js';

// The Vite build of app/ (npm run build).
const webRoot = fileURLToPath(new URL('../../dist', import.meta.url));
// The example family's gift photos (server/sample/).
const SAMPLE_PHOTO_DIR = fileURLToPath(new URL('../sample/photos/', import.meta.url));

/**
 * The Firebase-backed app: Firebase Auth ID tokens, Firestore behind deny-all
 * rules, and every permission enforced here.
 *
 * @param {object} deps
 * @param {import('./store.js').Store} deps.store
 * @param {import('./photos.js').PhotoStore} deps.photos
 * @param {import('./framblywish.js').Framblywish} [deps.framblywish] Without it, nothing is brought over.
 * @param {boolean} [deps.sampleFamily] Give each person their own example family on their first visit.
 * @param {import('firebase-admin/auth').TenantAwareAuth} deps.auth
 * @param {{ apiKey: string, authDomain: string, projectId: string, tenantId: string }} deps.webConfig
 *   Public Firebase web config for the browser.
 * @param {string[]} deps.allowedOrigins Origins allowed to send writes.
 * @param {import('./signin-mail.js').SigninMail} [deps.mail] Sends the sign-in emails. Without it the
 *   browser asks Google's sign-in service to send them.
 */
export default function createFirebaseApp({
  store,
  photos,
  framblywish,
  sampleFamily = false,
  auth,
  webConfig,
  allowedOrigins,
  mail,
}) {
  const app = express();
  app.disable('x-powered-by');
  // Cloud Run puts one proxy in front of the app.
  app.set('trust proxy', 1);
  // Local development and e2e tests: let the browser SDK reach the Auth emulator.
  const authEmulatorUrl = process.env.FIREBASE_AUTH_EMULATOR_HOST
    ? `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`
    : undefined;
  app.use(securityHeaders({ extraConnectSrc: authEmulatorUrl ? [authEmulatorUrl] : [] }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/api/config', (_req, res) => {
    res
      .set('Cache-Control', 'no-cache')
      .json({ ...webConfig, ownMail: Boolean(mail), ...(authEmulatorUrl ? { authEmulatorUrl } : {}) });
  });

  const { verifiedToken, requireUser, requireAdmin } = createAuth({ auth, store });
  app.use(
    '/api',
    noStore,
    requireSameOriginJson(allowedOrigins),
    express.json({ limit: '80kb' }),
    // Photo uploads are the one non-JSON body (see requireSameOriginJson).
    express.raw({ type: PHOTO_TYPES, limit: MAX_PHOTO_BYTES }),
  );
  if (mail) app.use('/api', createAuthMailApi({ store, mail, verifiedToken }));
  app.use('/api', createApi({ store, photos, framblywish, sampleFamily, requireUser, requireAdmin }));

  // The example family's photos, for the public tour (/demo.html) and nothing
  // secret: they are made-up gifts, the same for everyone.
  app.get('/sample-photos/:file', (req, res, next) => {
    const name = /^([a-z-]+)\.jpg$/.exec(req.params.file)?.[1];
    if (!name || !Object.hasOwn(SAMPLE_PHOTOS, name)) return next();
    res.set('Cache-Control', 'public, max-age=86400').sendFile(`${name}.jpg`, { root: SAMPLE_PHOTO_DIR });
  });

  // Hashed asset files can be cached for a long time; pages must revalidate.
  app.use('/assets', express.static(`${webRoot}/assets`, { immutable: true, maxAge: '365d', fallthrough: false }));
  app.use(express.static(webRoot, { extensions: ['html'] }));
  app.use(errorHandler);
  return app;
}
