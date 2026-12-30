'use strict';

const sharp = require('sharp');
const dbUnified = require('../db-unified');
const db = require('../db');
const { uid } = require('../store');
const { MAX_PIXEL_COUNT } = require('../utils/uploadValidation');

function updateHomepage(patch, photo) {
  return dbUnified.withTransaction(
    async () => {
      const content = await dbUnified.read('content', { throwOnError: true });
      const homepage = { ...content.homepage, ...patch };
      if (photo) {
        const storage = await db.getDb();
        const inserted = await storage.collection('photos').insertOne(photo);
        if (!inserted.acknowledged || inserted.insertedId !== photo._id) {
          throw new Error('Homepage photo insert was not acknowledged');
        }
      }
      if (!(await dbUnified.write('content', { ...content, homepage }))) {
        throw new Error('Homepage content update was not acknowledged');
      }
      return homepage;
    },
    { requireRollback: true, lockCollections: photo ? ['content', 'photos'] : ['content'] }
  );
}

async function saveHeroImage(buffer, user) {
  let cropped = null;
  try {
    const image = sharp(buffer, { limitInputPixels: MAX_PIXEL_COUNT });
    const metadata = await image.metadata();
    if (!['jpeg', 'png', 'gif', 'webp'].includes(metadata.format)) {
      throw new Error('Unsupported image format');
    }
    cropped = await image
      .resize(1920, 1080, { fit: 'cover', position: 'center' })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    throw Object.assign(
      new Error('Choose a valid JPEG, PNG, GIF or WebP image within the upload limit.'),
      { status: 400 }
    );
  }

  const id = uid('photo');
  const filename = `${id}.jpg`;
  const imageUrl = `/api/photos/${id}`;
  const updatedAt = new Date().toISOString();
  const photo = {
    _id: id,
    id,
    filename,
    type: 'homepage-hero',
    data: cropped.toString('base64'),
    mimeType: 'image/jpeg',
    size: cropped.length,
    createdAt: updatedAt,
    ownerUserId: String(user.id),
    uploadedBy: String(user.id),
  };
  await updateHomepage(
    {
      heroImage: imageUrl,
      heroImageUpdatedAt: updatedAt,
      heroImageUpdatedBy: user.email,
    },
    photo
  );
  return { imageUrl, filename };
}

module.exports = { updateHomepage, saveHeroImage };
