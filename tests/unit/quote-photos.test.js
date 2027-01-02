'use strict';

const sharp = require('sharp');
const { prepareQuotePhotos } = require('../../services/quotePhotos');

function sample(width, height) {
  return sharp({ create: { width, height, channels: 3, background: '#f9a800' } });
}

test('optional job photos are bounded and stripped of embedded metadata', async () => {
  expect(await prepareQuotePhotos()).toEqual([]);
  const photo = await sample(1200, 600).withMetadata().jpeg().toBuffer();
  const [result] = await prepareQuotePhotos([photo.toString('base64')]);
  const metadata = await sharp(Buffer.from(result, 'base64')).metadata();
  expect(metadata.format).toBe('jpeg');
  expect(metadata.width).toBe(960);
  expect(metadata.height).toBe(480);
  expect(metadata.exif).toBeUndefined();
});

test('bad files fail the whole submission before it can be saved', async () => {
  const jpeg = (await sample(16, 16).jpeg().toBuffer()).toString('base64');
  const oversized = (await sample(1400, 1200).jpeg().toBuffer()).toString('base64');
  const other = (await sample(16, 16).png().toBuffer()).toString('base64');
  for (const photos of [null, [jpeg, other], [oversized], Array(4).fill(jpeg), ['/9j/'], [jpeg.repeat(900)]]) {
    await expect(prepareQuotePhotos(photos)).rejects.toThrow();
  }
});
