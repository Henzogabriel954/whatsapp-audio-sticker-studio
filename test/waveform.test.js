import assert from 'node:assert/strict';
import test from 'node:test';
import { waveformFromPcm } from '../src/media/waveform.js';

test('waveformFromPcm returns 64 bars normalized between 0 and 100', () => {
  const sampleCount = 640;
  const pcm = Buffer.alloc(sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    const amplitude = Math.round((i / sampleCount) * 30000);
    pcm.writeInt16LE(i % 2 === 0 ? amplitude : -amplitude, i * 2);
  }

  const bars = waveformFromPcm(pcm, 64);
  assert.equal(bars.length, 64);
  assert.ok(bars instanceof Uint8Array);
  assert.equal(Math.max(...bars), 100);
  assert.ok(bars[0] < bars[63]);
});

test('waveformFromPcm handles empty PCM safely', () => {
  const bars = waveformFromPcm(Buffer.alloc(0), 64);
  assert.equal(bars.length, 64);
  assert.equal(Math.max(...bars), 0);
});
