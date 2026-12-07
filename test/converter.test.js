import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStickerFilter, clampPercent } from '../src/media/converter.js';

test('clampPercent bounds values to 0..100 and falls back on non-finite input', () => {
  assert.equal(clampPercent(50), 50);
  assert.equal(clampPercent(-25), 0);
  assert.equal(clampPercent(180), 100);
  assert.equal(clampPercent(Number.NaN), 50);
  assert.equal(clampPercent('abc', 25), 25);
});

test('buildStickerFilter generates centered RGBA pad filter for contain mode', () => {
  const filter = buildStickerFilter('contain', 15, { cropX: 100, cropY: 100 });
  assert.equal(
    filter,
    'fps=15,format=rgba,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000'
  );
});

test('buildStickerFilter generates parameterized crop offsets for cover mode', () => {
  assert.equal(
    buildStickerFilter('cover', 15),
    'fps=15,scale=512:512:force_original_aspect_ratio=increase,crop=512:512:trunc((iw-ow)*0.5000):trunc((ih-oh)*0.5000)'
  );
  assert.equal(
    buildStickerFilter('cover', 12, { cropX: 50, cropY: 100 }),
    'fps=12,scale=512:512:force_original_aspect_ratio=increase,crop=512:512:trunc((iw-ow)*0.5000):trunc((ih-oh)*1.0000)'
  );
  assert.equal(
    buildStickerFilter('cover', 12, { cropX: 50, cropY: 0 }),
    'fps=12,scale=512:512:force_original_aspect_ratio=increase,crop=512:512:trunc((iw-ow)*0.5000):trunc((ih-oh)*0.0000)'
  );
  assert.equal(
    buildStickerFilter('cover', 10, { cropX: 0, cropY: 50 }),
    'fps=10,scale=512:512:force_original_aspect_ratio=increase,crop=512:512:trunc((iw-ow)*0.0000):trunc((ih-oh)*0.5000)'
  );
  assert.equal(
    buildStickerFilter('cover', 10, { cropX: 100, cropY: 50 }),
    'fps=10,scale=512:512:force_original_aspect_ratio=increase,crop=512:512:trunc((iw-ow)*1.0000):trunc((ih-oh)*0.5000)'
  );
});

test('buildStickerFilter clamps out-of-range crop coordinates safely', () => {
  assert.equal(
    buildStickerFilter('cover', 15, { cropX: -20, cropY: 180 }),
    'fps=15,scale=512:512:force_original_aspect_ratio=increase,crop=512:512:trunc((iw-ow)*0.0000):trunc((ih-oh)*1.0000)'
  );
});
