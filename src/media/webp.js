const WEBP_HEADER_SIZE = 12;

/**
 * Parses a RIFF WebP buffer to inspect canvas dimensions, animation state, frame count, and exact duration.
 *
 * @param {Buffer} buffer
 * @returns {{ width: number | null, height: number | null, animated: boolean, hasAlpha: boolean, frames: number, durationMs: number, duration: number } | null}
 */
export function parseWebp(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < WEBP_HEADER_SIZE) {
    return null;
  }
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP') {
    return null;
  }

  const info = {
    width: null,
    height: null,
    animated: false,
    hasAlpha: false,
    frames: 0,
    durationMs: 0,
    duration: 0
  };

  let offset = WEBP_HEADER_SIZE;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    if (dataStart + chunkSize > buffer.length) break;

    if (chunkId === 'VP8X' && chunkSize >= 10) {
      const flags = buffer[dataStart];
      info.animated = Boolean(flags & 0x02);
      info.hasAlpha = Boolean(flags & 0x10);
      info.width = 1 + buffer.readUIntLE(dataStart + 4, 3);
      info.height = 1 + buffer.readUIntLE(dataStart + 7, 3);
    } else if (chunkId === 'VP8L' && chunkSize >= 5 && buffer[dataStart] === 0x2f) {
      const b1 = buffer[dataStart + 1];
      const b2 = buffer[dataStart + 2];
      const b3 = buffer[dataStart + 3];
      const b4 = buffer[dataStart + 4];
      info.width = 1 + (b1 | ((b2 & 0x3f) << 8));
      info.height = 1 + ((b2 >> 6) | (b3 << 2) | ((b4 & 0x0f) << 10));
      info.hasAlpha = Boolean(b4 & 0x10);
    } else if (
      chunkId === 'VP8 ' &&
      chunkSize >= 10 &&
      buffer[dataStart + 3] === 0x9d &&
      buffer[dataStart + 4] === 0x01 &&
      buffer[dataStart + 5] === 0x2a
    ) {
      info.width = buffer.readUInt16LE(dataStart + 6) & 0x3fff;
      info.height = buffer.readUInt16LE(dataStart + 8) & 0x3fff;
    } else if (chunkId === 'ALPH') {
      info.hasAlpha = true;
    } else if (chunkId === 'ANIM') {
      info.animated = true;
    } else if (chunkId === 'ANMF' && chunkSize >= 16) {
      info.frames += 1;
      info.durationMs += buffer.readUIntLE(dataStart + 12, 3);
    }

    offset = dataStart + chunkSize + (chunkSize & 1);
  }

  info.duration = info.durationMs / 1000;
  return info;
}

/**
 * Builds the EXIF payload recognized by WhatsApp for sticker pack attribution.
 *
 * @param {{ packId?: string, packName?: string, packAuthor?: string, emojis?: string[] }} metadata
 */
export function buildWhatsAppExif({ packId, packName = '', packAuthor = '', emojis = ['🎧'] }) {
  const resolvedPackId =
    packId ||
    `com.audiosticker.studio.${Buffer.from(`${packName}|${packAuthor}`).toString('hex').slice(0, 12) || 'default'}`;

  const jsonPayload = Buffer.from(
    JSON.stringify({
      'sticker-pack-id': resolvedPackId,
      'sticker-pack-name': String(packName).slice(0, 64),
      'sticker-pack-publisher': String(packAuthor).slice(0, 64),
      emojis: Array.isArray(emojis) && emojis.length > 0 ? emojis : ['🎧']
    }),
    'utf8'
  );

  const tiffHeader = Buffer.from([
    0x49, 0x49, 0x2a, 0x00,
    0x08, 0x00, 0x00, 0x00,
    0x01, 0x00,
    0x41, 0x57, 0x07, 0x00,
    0x00, 0x00, 0x00, 0x00,
    0x16, 0x00, 0x00, 0x00
  ]);
  tiffHeader.writeUInt32LE(jsonPayload.length, 14);
  return Buffer.concat([tiffHeader, jsonPayload]);
}

/**
 * Injects WhatsApp sticker EXIF metadata into an existing RIFF WebP buffer.
 *
 * @param {Buffer} webpBuffer
 * @param {{ packName?: string, packAuthor?: string, emojis?: string[] }} metadata
 * @returns {Buffer}
 */
export function injectStickerExif(webpBuffer, metadata) {
  const parsed = parseWebp(webpBuffer);
  if (!parsed) {
    throw new Error('Buffer inválido: não é um arquivo WebP RIFF.');
  }

  const chunks = [];
  let offset = WEBP_HEADER_SIZE;
  while (offset + 8 <= webpBuffer.length) {
    const id = webpBuffer.toString('ascii', offset, offset + 4);
    const size = webpBuffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    if (dataStart + size > webpBuffer.length) break;
    chunks.push({ id, data: webpBuffer.subarray(dataStart, dataStart + size) });
    offset = dataStart + size + (size & 1);
  }

  const filtered = chunks.filter((c) => c.id !== 'EXIF');
  const vp8xChunk = filtered.find((c) => c.id === 'VP8X');

  if (!vp8xChunk) {
    const w = parsed.width || 512;
    const h = parsed.height || 512;
    const vp8xData = Buffer.alloc(10);
    let flags = 0x08; // EXIF flag
    if (parsed.hasAlpha) flags |= 0x10;
    if (parsed.animated) flags |= 0x02;
    if (filtered.some((c) => c.id === 'ICCP')) flags |= 0x20;
    if (filtered.some((c) => c.id === 'XMP ')) flags |= 0x04;
    vp8xData.writeUInt32LE(flags, 0);
    vp8xData.writeUIntLE(w - 1, 4, 3);
    vp8xData.writeUIntLE(h - 1, 7, 3);
    filtered.unshift({ id: 'VP8X', data: vp8xData });
  } else {
    vp8xChunk.data = Buffer.from(vp8xChunk.data);
    vp8xChunk.data[0] |= 0x08;
  }

  filtered.push({ id: 'EXIF', data: buildWhatsAppExif(metadata) });

  const bodyParts = [Buffer.from('WEBP', 'ascii')];
  for (const chunk of filtered) {
    const header = Buffer.alloc(8);
    header.write(chunk.id, 0, 4, 'ascii');
    header.writeUInt32LE(chunk.data.length, 4);
    bodyParts.push(header, chunk.data);
    if (chunk.data.length % 2 === 1) {
      bodyParts.push(Buffer.from([0x00]));
    }
  }

  const body = Buffer.concat(bodyParts);
  const riffHeader = Buffer.alloc(8);
  riffHeader.write('RIFF', 0, 4, 'ascii');
  riffHeader.writeUInt32LE(body.length, 4);
  return Buffer.concat([riffHeader, body]);
}
