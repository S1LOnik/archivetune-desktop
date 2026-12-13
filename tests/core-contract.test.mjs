import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('Desktop ships the canonical core revision, schema and Connect versions', () => {
  const raw = readFileSync(new URL('../src/shared/core-manifest.json', import.meta.url), 'utf8');
  const manifest = JSON.parse(raw);
  assert.equal(manifest.contractVersion, 1);
  assert.deepEqual([manifest.connect.version, manifest.connect.extensionVersion], [1, 2]);
  assert.equal(createHash('sha256').update(raw.replaceAll('\r\n', '\n')).digest('hex'),
    'aa42f87c7f7f534eb19c5dc330882ce76d48ef56f6543d927020bd17ff6d189d');
  assert.deepEqual(JSON.parse(readFileSync(new URL('../dist/shared/core-manifest.json', import.meta.url))), manifest);
});
