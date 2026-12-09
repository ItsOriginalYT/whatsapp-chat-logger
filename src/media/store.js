'use strict';
const path = require('node:path');
const { createHash } = require('node:crypto');
const { atomicWrite, readJson } = require('../storage/files');
const { dayMYT } = require('../system/time');
const fs = require('node:fs/promises');

function mediaNumber(value) {
  const suffix = String(value % 1000).padStart(3, '0');
  let letters = Math.floor(value / 1000), prefix = '';
  do { prefix = String.fromCharCode(97 + letters % 26) + prefix; letters = Math.floor(letters / 26); } while (letters);
  return prefix.padStart(2, 'a') + suffix;
}

class MediaStore {
  constructor(root, maxMB, preview = {}) { this.root = root; this.maxBytes = maxMB * 1024 * 1024; this.preview = preview; this.tail = Promise.resolve(); }
  save(media, record) {
    const work = this.tail.then(async () => {
      if (typeof media.data !== 'string' || media.data.length > Math.ceil(this.maxBytes / 3) * 4 + 4) throw new Error('Media exceeds configured limit');
      const buffer = Buffer.from(media.data, 'base64');
      if (!buffer.length || buffer.length > this.maxBytes) throw new Error('Empty or oversized media');
      const hash = createHash('sha256').update(buffer).digest('hex');
      const date = dayMYT(record.timestamp);
      const indexFile = path.join(this.root, 'system', 'media-index.json');
      const index = await readJson(indexFile, {});
      const day = index[date] ||= { next: 0, hashes: {} };
      if (day.hashes[hash]) return { ...day.hashes[hash], originalFilename: media.filename || null, duplicate: true };
      const mime = String(media.mimetype || 'application/octet-stream').split(';')[0].toLowerCase();
      const extensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
        'video/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'application/pdf': 'pdf' };
      const image = mime.startsWith('image/') || record.isGif;
      const category = record.messageType === 'sticker' ? 'sticker' : record.isGif ? 'gif' : image ? 'image' : 'attachment';
      const relative = `${image ? 'latest-images' : 'latest-attachments'}/${category}-${date}-${mediaNumber(day.next++)}.${extensions[mime] || 'bin'}`;
      // Reserve the counter first; a crash can leave a gap, never a reused filename.
      await atomicWrite(indexFile, JSON.stringify(index));
      await atomicWrite(path.join(this.root, relative), buffer);
      const reference = { path: relative, hash, mimeType: mime, size: buffer.length, originalFilename: media.filename || null };
      if (this.preview.enabled && mime.startsWith('image/')) {
        try {
          const preview = await require('sharp')(buffer, { animated: false, limitInputPixels: 40000000 }).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
          reference.preview = relative.replace(/\.[^.]+$/, '-preview.png');
          await atomicWrite(path.join(this.root, reference.preview), preview);
        } catch { reference.previewError = 'Preview unavailable; original preserved'; }
      }
      if (this.preview.enabled && mime.startsWith('video/') && this.preview.ffmpeg_path) {
        const temporary = path.join(this.root, 'system', `${require('node:crypto').randomUUID()}-preview.png`);
        try {
          await require('node:util').promisify(require('node:child_process').execFile)(this.preview.ffmpeg_path,
            ['-v', 'error', '-y', '-i', path.join(this.root, relative), '-frames:v', '1', '-vf', "scale=w='min(1600,iw)':h=-2", temporary], { timeout: 30000, windowsHide: true, maxBuffer: 1024 * 1024 });
          const image = await fs.readFile(temporary); if (image.length > 16 * 1024 * 1024) throw new Error('Preview too large');
          reference.preview = `latest-images/${path.basename(relative).replace(/\.[^.]+$/, '-preview.png')}`;
          await atomicWrite(path.join(this.root, reference.preview), image);
        } catch { reference.previewError = 'Video preview unavailable; original preserved'; }
        finally { await fs.unlink(temporary).catch(() => {}); }
      }
      day.hashes[hash] = reference;
      await atomicWrite(indexFile, JSON.stringify(index));
      return { ...reference, duplicate: false };
    });
    this.tail = work.catch(() => {});
    return work;
  }
}
module.exports = { MediaStore, mediaNumber };
