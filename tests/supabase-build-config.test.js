import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function collectJavaScriptFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return collectJavaScriptFiles(path);
    return entry.isFile() && path.endsWith('.js') ? [path] : [];
  });
}

test('browser bundle receives only the explicitly allowlisted Supabase settings', (t) => {
  const files = collectJavaScriptFiles('dist');
  if (files.length === 0) {
    t.skip('Production build output is not present; run npm run build before this test.');
    return;
  }

  const bundle = files.map((file) => readFileSync(file, 'utf8')).join('\n');
  assert.match(bundle, /https:\/\/test-project\.supabase\.co/);
  assert.match(bundle, /test-publishable-key/);
  assert.doesNotMatch(bundle, /DO_NOT_EXPOSE_SUPABASE_SERVICE_ROLE_SENTINEL/);
});
