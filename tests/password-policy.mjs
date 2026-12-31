import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkPassword, generatePassword } from '../services/passwordPolicy.ts';

assert.deepEqual(checkPassword('Harbour7crane'), []);
assert.ok(checkPassword('123456').includes('length'));
assert.ok(checkPassword('Password2026').includes('common'));
assert.ok(checkPassword('Truck12345Go').includes('common'));
assert.ok(checkPassword('Boaaaat77Sea').includes('common'));
assert.ok(checkPassword('Yasmine2026x', 'yasmine@nilefleet.com').includes('personal'));
assert.ok(checkPassword('Aa1' + 'ب'.repeat(40)).includes('tooLong'));
assert.deepEqual(checkPassword('harbour7crane'), ['upper']);
const made = new Set(Array.from({ length: 500 }, () => generatePassword()));
assert.equal(made.size, 500);
for (const p of made) { assert.equal(p.length, 16); assert.deepEqual(checkPassword(p), []); }

// The server keeps its own copy of the rule; make sure they stay in step.
const words = file => readFileSync(new URL(file, import.meta.url), 'utf8').match(/const COMMON\s*=\s*\[([^\]]+)\]/)[1].match(/[a-z0-9]+/g);
assert.deepEqual(words('../supabase/functions/create-user/index.ts'), words('../services/passwordPolicy.ts'));
console.log('password policy: ok');
