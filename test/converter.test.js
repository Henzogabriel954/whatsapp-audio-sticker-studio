import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStickerFilter, clampPercent, clampZoom } from '../src/media/converter.js';

test('clampPercent bounds values to 0..100 and falls back on non-finite input', () => {
  assert.equal(clampPercent(50), 50);
  assert.equal(clampPercent(-25), 0);
  assert.equal(clampPercent(180), 100);
  assert.equal(clampPercent(Number.NaN), 50);
  assert.equal(clampPercent('abc', 25), 25);
});

test('clampZoom bounds values to 0.5..3.0 and falls back on non-finite input', () => {
  assert.equal(clampZoom(1), 1);
  assert.equal(clampZoom(0.5), 0.5);
  assert.equal(clampZoom(2), 2);
  assert.equal(clampZoom(3), 3);
  assert.equal(clampZoom(0.1), 0.5);
  assert.equal(clampZoom(-2), 0.5);
  assert.equal(clampZoom(5), 3);
  assert.equal(clampZoom(Number.NaN), 1);
  assert.equal(clampZoom('abc', 1.5), 1.5);
});

test('buildStickerFilter generates RGBA pad+crop filter for contain mode', () => {
  const filter = buildStickerFilter('contain', 15, { cropX: 100, cropY: 100 });
  assert.equal(
    filter,
    'fps=15,format=rgba,scale=512:512:force_original_aspect_ratio=decrease,pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:trunc((iw-ow)*1.0000):trunc((ih-oh)*1.0000)'
  );
});

test('buildStickerFilter generates parameterized crop offsets for cover mode', () => {
  assert.equal(
    buildStickerFilter('cover', 15),
    'fps=15,format=rgba,scale=512:512:force_original_aspect_ratio=increase,pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:trunc((iw-ow)*0.5000):trunc((ih-oh)*0.5000)'
  );
  assert.equal(
    buildStickerFilter('cover', 12, { cropX: 50, cropY: 100 }),
    'fps=12,format=rgba,scale=512:512:force_original_aspect_ratio=increase,pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:trunc((iw-ow)*0.5000):trunc((ih-oh)*1.0000)'
  );
  assert.equal(
    buildStickerFilter('cover', 12, { cropX: 50, cropY: 0 }),
    'fps=12,format=rgba,scale=512:512:force_original_aspect_ratio=increase,pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:trunc((iw-ow)*0.5000):trunc((ih-oh)*0.0000)'
  );
  assert.equal(
    buildStickerFilter('cover', 10, { cropX: 0, cropY: 50 }),
    'fps=10,format=rgba,scale=512:512:force_original_aspect_ratio=increase,pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:trunc((iw-ow)*0.0000):trunc((ih-oh)*0.5000)'
  );
  assert.equal(
    buildStickerFilter('cover', 10, { cropX: 100, cropY: 50 }),
    'fps=10,format=rgba,scale=512:512:force_original_aspect_ratio=increase,pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:trunc((iw-ow)*1.0000):trunc((ih-oh)*0.5000)'
  );
});

test('buildStickerFilter supports zoom scaling (0.5, 1, 2) and clamps out-of-range zoom', () => {
  assert.equal(
    buildStickerFilter('contain', 15, { zoom: 0.5 }),
    'fps=15,format=rgba,scale=256:256:force_original_aspect_ratio=decrease,pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:trunc((iw-ow)*0.5000):trunc((ih-oh)*0.5000)'
  );
  assert.equal(
    buildStickerFilter('cover', 15, { zoom: 1 }),
    'fps=15,format=rgba,scale=512:512:force_original_aspect_ratio=increase,pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:trunc((iw-ow)*0.5000):trunc((ih-oh)*0.5000)'
  );
  assert.equal(
    buildStickerFilter('cover', 15, { cropX: 25, cropY: 75, zoom: 2 }),
    'fps=15,format=rgba,scale=1024:1024:force_original_aspect_ratio=increase,pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:trunc((iw-ow)*0.2500):trunc((ih-oh)*0.7500)'
  );
  assert.equal(
    buildStickerFilter('contain', 12, { zoom: 0.1 }),
    'fps=12,format=rgba,scale=256:256:force_original_aspect_ratio=decrease,pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:trunc((iw-ow)*0.5000):trunc((ih-oh)*0.5000)'
  );
  assert.equal(
    buildStickerFilter('cover', 12, { zoom: 9 }),
    'fps=12,format=rgba,scale=1536:1536:force_original_aspect_ratio=increase,pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:trunc((iw-ow)*0.5000):trunc((ih-oh)*0.5000)'
  );
});

test('buildStickerFilter clamps out-of-range crop coordinates safely', () => {
  assert.equal(
    buildStickerFilter('cover', 15, { cropX: -20, cropY: 180 }),
    'fps=15,format=rgba,scale=512:512:force_original_aspect_ratio=increase,pad=max(iw\\,512):max(ih\\,512):(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:trunc((iw-ow)*0.0000):trunc((ih-oh)*1.0000)'
  );
});
