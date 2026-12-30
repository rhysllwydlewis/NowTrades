'use strict';

const { randomBytes } = require('node:crypto');
const path = require('node:path');
const multer = require('multer');

const { COLLAGE_DIRECTORY, mimeFor } = require('./homepageCollageCatalog');

function createCollageUpload(directory = COLLAGE_DIRECTORY) {
  return multer({
    storage: multer.diskStorage({
      destination: directory,
      filename(_req, file, done) {
        const suffix = `${Date.now()}-${randomBytes(8).toString('hex')}`;
        done(null, `collage-${suffix}${path.extname(file.originalname)}`);
      },
    }),
    limits: { fileSize: 10 * 1024 * 1024, files: 10 },
    fileFilter(_req, file, done) {
      const mime = mimeFor(file.originalname);
      if (!mime || file.mimetype !== mime) {
        return done(
          Object.assign(new Error('Choose a JPEG, PNG, WebP, GIF, MP4, WebM or MOV file.'), {
            status: 400,
          })
        );
      }
      return done(null, true);
    },
  }).array('media', 10);
}

module.exports = { createCollageUpload };
