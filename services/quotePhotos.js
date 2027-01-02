'use strict';

const sharp = require('sharp');

// Only accept small, single-frame JPEGs. Decode and re-encode without metadata.
// The bytes live with the enquiry and never acquire a public upload URL.
async function prepareQuotePhotos(photos) {
  if (photos === undefined) {
    return [];
  }
  if (!Array.isArray(photos) || photos.length > 3) {
    throw new Error('Choose up to three photos.');
  }
  const prepared = [];
  for (const photo of photos) {
    if (
      typeof photo !== 'string' ||
      photo.length > 240000 ||
      !photo.startsWith('/9j/') ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(photo)
    ) {
      throw new Error('Invalid photo.');
    }
    const image = sharp(Buffer.from(photo, 'base64'), { limitInputPixels: 1600000 });
    const meta = await image.metadata();
    if (meta.format !== 'jpeg' || (meta.pages || 1) > 1) {
      throw new Error('Unsupported photo.');
    }
    const bytes = await image.rotate().resize(960, 960, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 78 }).toBuffer();
    if (bytes.length > 200000) {
      throw new Error('Photo too large.');
    }
    prepared.push(bytes.toString('base64'));
  }
  return prepared;
}

module.exports = { prepareQuotePhotos };
