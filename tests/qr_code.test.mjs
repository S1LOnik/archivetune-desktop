import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { generateQrMatrix } = require('../dist/shared/qrCode.js');

test('generateQrMatrix produces valid QR matrix for Connect pairing URI', () => {
  const uri =
    'archivetune-connect://pair?host=100.64.0.5&port=27481&pin=123456&deviceId=dev-1234&name=Desktop';
  const mat = generateQrMatrix(uri);

  assert.ok(Array.isArray(mat));
  const size = mat.length;
  assert.ok(size >= 21);
  assert.equal((size - 17) % 4, 0);
  for (const row of mat) {
    assert.equal(row.length, size);
  }

  // Top-left 7x7 finder pattern outer ring & center 3x3
  assert.equal(mat[0][0], true);
  assert.equal(mat[0][6], true);
  assert.equal(mat[6][0], true);
  assert.equal(mat[3][3], true);
  assert.equal(mat[1][1], false);

  // Dark module at (size - 8, 8)
  assert.equal(mat[size - 8][8], true);
});
