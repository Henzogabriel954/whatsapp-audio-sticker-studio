import assert from 'node:assert/strict';
import test from 'node:test';
import { injectStickerExif, parseWebp } from '../src/media/webp.js';

function makeChunk(id, data) {
  const header = Buffer.alloc(8);
  header.write(id, 0, 4, 'ascii');
  header.writeUInt32LE(data.length, 4);
  const pad = data.length % 2 === 1 ? Buffer.from([0x00]) : Buffer.alloc(0);
  return Buffer.concat([header, data, pad]);
}

function buildSyntheticAnimatedWebp(durationsMs) {
  const vp8xData = Buffer.alloc(10);
  vp8xData[0] = 0x02 | 0x10; // animated + alpha
  vp8xData.writeUIntLE(511, 4, 3);
  vp8xData.writeUIntLE(511, 7, 3);

  const animData = Buffer.alloc(6);
  const chunks = [makeChunk('VP8X', vp8xData), makeChunk('ANIM', animData)];

  for (const ms of durationsMs) {
    const anmfData = Buffer.alloc(20);
    anmfData.writeUIntLE(ms, 12, 3);
    chunks.push(makeChunk('ANMF', anmfData));
  }

  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), ...chunks]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 4, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

test('parseWebp reads dimensions, frame count, and exact durationMs from ANMF chunks', () => {
  const buf = buildSyntheticAnimatedWebp([200, 200, 250]);
  const parsed = parseWebp(buf);

  assert.ok(parsed);
  assert.equal(parsed.width, 512);
  assert.equal(parsed.height, 512);
  assert.equal(parsed.animated, true);
  assert.equal(parsed.hasAlpha, true);
  assert.equal(parsed.frames, 3);
  assert.equal(parsed.durationMs, 650);
  assert.equal(parsed.duration, 0.65);
});

test('injectStickerExif adds EXIF metadata and preserves animated durationMs', () => {
  const buf = buildSyntheticAnimatedWebp([100, 150, 250]);
  const withExif = injectStickerExif(buf, {
    packName: 'Meu Pack',
    packAuthor: 'Estudio'
  });

  const parsed = parseWebp(withExif);
  assert.ok(parsed);
  assert.equal(parsed.frames, 3);
  assert.equal(parsed.durationMs, 500);
  assert.ok(withExif.includes(Buffer.from('EXIF', 'ascii')));
  assert.ok(withExif.includes(Buffer.from('Meu Pack', 'utf8')));
  assert.equal(Boolean(withExif[20] & 0x08), true);
});

test('parseWebp returns null for non-WebP buffers', () => {
  assert.equal(parseWebp(Buffer.from('not a webp')), null);
});
