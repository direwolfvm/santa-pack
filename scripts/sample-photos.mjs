// Make the example family's gift photos with the OpenAI image API, once, on a
// developer's machine. The pictures are committed (server/sample/photos/); the
// app never calls OpenAI. Run with OPENAI_API_KEY in the environment:
//   node scripts/sample-photos.mjs [name ...]   (no names: any that are missing)
// Needs macOS `sips` to shrink each picture to a 640px JPEG.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SAMPLE_PHOTOS } from '../server/sample/family.js';

const key = process.env.OPENAI_API_KEY;
if (!key) throw new Error('Set OPENAI_API_KEY.');
const model = process.env.OPENAI_IMAGE_MODEL ?? 'gpt-image-2';
const out = new URL('../server/sample/photos/', import.meta.url).pathname;
const scratch = mkdtempSync(join(tmpdir(), 'sample-photos-'));
const style =
  'Cozy, warm product photo on a wooden table by a window, soft winter daylight, shallow depth of field, no people, no text or logos.';

const wanted = process.argv.slice(2);
const todo = Object.entries(SAMPLE_PHOTOS).filter(([name]) =>
  wanted.length ? wanted.includes(name) : !existsSync(join(out, `${name}.jpg`)),
);
await Promise.all(
  todo.map(async ([name, subject]) => {
    const response = await fetch('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt: `${subject}. ${style}`, size: '1024x1024', quality: 'medium', n: 1 }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(`${name}: ${response.status} ${body?.error?.message ?? ''}`);
    const png = join(scratch, `${name}.png`);
    writeFileSync(png, Buffer.from(body.data[0].b64_json, 'base64'));
    execFileSync(
      'sips',
      ['-Z', '640', '-s', 'format', 'jpeg', '-s', 'formatOptions', '72', png, '--out', join(out, `${name}.jpg`)],
      {
        stdio: 'ignore',
      },
    );
    console.log('made', name);
  }),
);
