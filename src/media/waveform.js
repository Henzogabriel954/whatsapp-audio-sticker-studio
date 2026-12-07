import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Reduces signed 16-bit LE mono PCM audio into normalized 0..100 loudness bars.
 *
 * @param {Buffer} pcm
 * @param {number} [bars]
 * @returns {Uint8Array}
 */
export function waveformFromPcm(pcm, bars = 64) {
  const sampleCount = Math.floor(pcm.length / 2);
  const levels = new Array(bars).fill(0);
  if (sampleCount === 0) return Uint8Array.from(levels);

  const samplesPerBar = Math.max(1, Math.floor(sampleCount / bars));
  for (let bar = 0; bar < bars; bar++) {
    const start = bar * samplesPerBar;
    const end = Math.min(sampleCount, start + samplesPerBar);
    let sum = 0;
    for (let i = start; i < end; i++) {
      sum += Math.abs(pcm.readInt16LE(i * 2));
    }
    levels[bar] = end > start ? sum / (end - start) : 0;
  }

  const peak = Math.max(...levels) || 1;
  return Uint8Array.from(levels.map((value) => Math.round((value / peak) * 100)));
}

/**
 * Extracts 8 kHz mono PCM via FFmpeg and computes a 64-bar WhatsApp audio waveform.
 *
 * @param {string} audioPath
 * @returns {Promise<Uint8Array>}
 */
export async function computeWaveform(audioPath) {
  const { stdout } = await execFileAsync(
    'ffmpeg',
    ['-v', 'error', '-i', audioPath, '-vn', '-f', 's16le', '-ac', '1', '-ar', '8000', '-'],
    { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 30_000 }
  );
  return waveformFromPcm(stdout);
}
