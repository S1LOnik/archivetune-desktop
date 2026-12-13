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
    '1f3ec2de635229106bb02e52524d9259f4800040f809b1be6f7c4408c9bc0b57');
  assert.deepEqual(JSON.parse(readFileSync(new URL('../dist/shared/core-manifest.json', import.meta.url))), manifest);
});
