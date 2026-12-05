// Clear one person's gifts out of a giving round, so their Framblywish gifts
// come over again from scratch on their next visit. A dry run unless --apply.
//
//   node --env-file=.env scripts/clear-gifts.mjs <email>                    lists their giving rounds
//   node --env-file=.env scripts/clear-gifts.mjs <email> <roundId>          shows what would go
//   node --env-file=.env scripts/clear-gifts.mjs <email> <roundId> --apply  deletes it
//
// It deletes their packages in that round and the photos in them, and forgets
// every Framblywish gift they removed in Santa Pack (importDismissals), so
// nothing they marked there is held back. Nobody else's gifts are touched.
import { loadConfig } from '../server/config.js';
import { connectFirebase } from '../server/firebase/admin.js';
import { asPresent } from '../server/firebase/store.js';
import { photoPrefix } from '../server/firebase/photos.js';
import { giftSummary } from '../server/game/rules.js';

const [email, roundId] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const apply = process.argv.includes('--apply');
if (!email) {
  console.error('Usage: node scripts/clear-gifts.mjs <email> [roundId] [--apply]');
  process.exit(1);
}

const { db, auth, bucket } = connectFirebase(loadConfig(process.env));
const account = await auth.getUserByEmail(email).catch(() => null);
if (!account) {
  console.error(`No account for ${email}.`);
  process.exit(1);
}
const uid = account.uid;
const mine = (await db.collection('presents').where('giverUid', '==', uid).get()).docs.map(asPresent);

if (!roundId) {
  /** @type {Map<string, import('../server/game/rules.js').Present[]>} */
  const byRound = new Map();
  for (const p of mine) byRound.set(p.roundId, [...(byRound.get(p.roundId) ?? []), p]);
  for (const [id, presents] of byRound) {
    const round = (await db.collection('rounds').doc(id).get()).data();
    const family = round ? (await db.collection('families').doc(round.familyId).get()).data() : null;
    console.log(
      `${id}  ${family?.name ?? '?'} / ${round?.name ?? '?'} (${round?.stage ?? 'gone'}): ${presents.length} packages`,
    );
  }
  if (!byRound.size) console.log(`${email} has no gifts in any round.`);
  process.exit(0);
}

const round = (await db.collection('rounds').doc(roundId).get()).data();
if (!round) {
  console.error(`No round ${roundId}.`);
  process.exit(1);
}
if (round.stage !== 'giving') {
  console.error(`That round is ${round.stage}. Only a giving round can be cleared.`);
  process.exit(1);
}
const packages = mine.filter((p) => p.roundId === roundId);
const dismissals = (await db.collection('importDismissals').where('uid', '==', uid).get()).docs;

console.log(`${email}, round "${round.name}" (${roundId}):`);
for (const p of packages) {
  console.log(`  package ${p.id} for ${p.receiverUid}: ${giftSummary(p.gifts)}`);
}
console.log(`  ${packages.length} packages to delete, with their photos.`);
console.log(
  `  ${dismissals.length} removed Framblywish gifts to forget: ${dismissals.map((d) => d.id).join(', ') || 'none'}`,
);

if (!apply) {
  console.log('Dry run: nothing changed. Add --apply to delete.');
  process.exit(0);
}

const batch = db.batch();
for (const p of packages) batch.delete(db.collection('presents').doc(p.id));
for (const d of dismissals) batch.delete(d.ref);
await batch.commit();
for (const p of packages) {
  await bucket.deleteFiles({ prefix: photoPrefix(p, { id: p.roundId }, p), force: true });
  for (const g of p.gifts) if (g.photo) await bucket.file(g.photo.path).delete({ ignoreNotFound: true });
}
await db.collection('audit').add({
  at: new Date().toISOString(),
  uid: 'clear-gifts',
  action: 'round.clear-gifts',
  target: { roundId, uid, packages: packages.length, dismissals: dismissals.length },
});
console.log(`Deleted ${packages.length} packages and forgot ${dismissals.length} removed gifts.`);
