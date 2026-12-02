// Signs every seeded account in against the running prototype and records which ones work, so the
// test workbook lists a credential only when it has actually signed in. It also records the roles
// registry with its feature ids, which only the running prototype serves.
//
//   npm run dev        (in another terminal)
//   node scripts/verify-test-logins.mjs
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const B = process.env.BASE ?? 'http://localhost:4000';
const SEED = 'packages/server/src/data/seed';

// every seeded object that has an email, read by matching the braces around it
function accountsInSource(src) {
  const out = [];
  const re = /email:\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    let depth = 0; let start = null;
    for (let j = m.index; j >= 0; j -= 1) {
      if (src[j] === '}') depth += 1;
      else if (src[j] === '{') { if (depth === 0) { start = j; break; } depth -= 1; }
    }
    if (start === null) continue;
    depth = 0; let end = null;
    for (let j = start; j < src.length; j += 1) {
      if (src[j] === '{') depth += 1;
      else if (src[j] === '}') { depth -= 1; if (depth === 0) { end = j; break; } }
    }
    if (end === null) continue;
    out.push({ email: m[1], body: src.slice(start, end + 1) });
  }
  return out;
}

const found = new Map();
for (const file of readdirSync(SEED).filter((f) => f.endsWith('.js'))) {
  for (const { email, body } of accountsInSource(readFileSync(join(SEED, file), 'utf8'))) {
    if (found.has(email)) continue;
    const pick = (re) => (body.match(re) ?? [])[1] ?? null;
    const rolesRaw = pick(/roles:\s*\[([^\]]*)\]/);
    found.set(email, {
      email,
      name: [pick(/firstName:\s*'([^']*)'/), pick(/lastName:\s*'([^']*)'/)].filter(Boolean).join(' '),
      roles: rolesRaw ? [...rolesRaw.matchAll(/'([^']+)'/g)].map((x) => x[1]) : [],
      vendor: pick(/vendorName:\s*'([^']*)'/),
      password: pick(/password:\s*'([^']*)'/),
      source: file,
    });
  }
}

const verified = [];
for (const a of found.values()) {
  const sessionId = `verify-${a.email.replace(/[^a-z0-9]/g, '')}`;
  const answer = await fetch(`${B}/api/identity/sign-in`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-session': sessionId, 'x-store-id': '1' },
    body: JSON.stringify({ email: a.email, password: a.password ?? 'demo' }),
  }).then((r) => r.json()).catch((err) => ({ ok: false, message: String(err) }));
  verified.push({ ...a, signsIn: answer.ok === true, why: answer.ok === true ? null : (answer.message ?? null) });
}

mkdirSync('trace', { recursive: true });
writeFileSync('trace/test-logins.json', JSON.stringify(verified, null, 1));
const roles = await fetch(`${B}/api/roles`).then((r) => r.json());
writeFileSync('trace/test-roles.json', JSON.stringify(roles, null, 1));
const works = verified.filter((v) => v.signsIn);
console.log(`seeded accounts found: ${verified.length}`);
console.log(`sign in on this pack:  ${works.length}`);
for (const v of verified.filter((x) => !x.signsIn)) console.log(`  not a login: ${v.email} (${v.why ?? 'no password in the seed'})`);
console.log('written: trace/test-logins.json, trace/test-roles.json');
