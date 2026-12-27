'use strict';
const { createHash, randomUUID } = require('crypto');
const { deflateSync } = require('zlib');
// Deterministic samples. Retain only a reference to known, harmless bytes;
// never retain arbitrary participant content, filename metadata, or KYC uploads.
function samplePdf() {
  const draw =
    'BT /F1 15 Tf 48 760 Td (NOWTRADES EXCHANGE - SYNTHETIC EVIDENCE) Tj 0 -24 Td /F1 11 Tf (Sandbox fixture only. Not an official registry record.) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(draw)} >>\nstream\n${draw}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, obj] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  }
  const start = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets
    .slice(1)
    .map(n => `${String(n).padStart(10, '0')} 00000 n \n`)
    .join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(pdf);
}
function samplePng() {
  const width = 112,
    height = 64,
    header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  function chunk(name, data) {
    const tag = Buffer.from(name),
      payload = Buffer.concat([tag, data]);
    let crc = 0xffffffff;
    for (const b of payload) {
      crc ^= b;
      for (let n = 0; n < 8; n++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    const dst = Buffer.alloc(data.length + 12);
    dst.writeUInt32BE(data.length);
    payload.copy(dst, 4);
    dst.writeUInt32BE(~crc >>> 0, dst.length - 4);
    return dst;
  }
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * (width * 3 + 1) + 1 + x * 3;
      const box = x > 7 && x < 104 && y > 7 && y < 56,
        line =
          box &&
          ((x > 16 && x < 22 && y > 16 && y < 47) ||
            (x > 35 && x < 88 && [22, 23, 32, 33, 42, 43].includes(y)));
      const rgb = line ? [249, 166, 35] : box ? [22, 45, 63] : [240, 244, 247];
      for (let c = 0; c < 3; c++) {
        raw[i + c] = rgb[c];
      }
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const samples = {
  pdf: { type: 'application/pdf', bytes: samplePdf() },
  png: { type: 'image/png', bytes: samplePng() },
};
const hash = b => createHash('sha256').update(b).digest('hex');
function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code });
}
function safeSample(ext) {
  if (!Object.hasOwn(samples, ext)) {
    fail(404, 'NOT_FOUND', 'Sample not found.');
  }
  return samples[ext];
}
function validateUpload(body) {
  if (
    !body ||
    Array.isArray(body) ||
    Object.keys(body).some(
      k => !['fileName', 'mimeType', 'base64', 'purpose', 'requestId', 'dealId'].includes(k)
    )
  ) {
    fail(400, 'INVALID_UPLOAD', 'Invalid upload fields.');
  }
  const { fileName, mimeType, base64, purpose, requestId, dealId } = body;
  if (
    typeof fileName !== 'string' ||
    fileName.length > 120 ||
    Array.from(fileName).some(
      c => c.charCodeAt(0) < 32 || c === '/' || c === String.fromCharCode(92)
    )
  ) {
    fail(400, 'INVALID_FILENAME', 'Invalid file name.');
  }
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9_:.-]{8,100}$/u.test(requestId)) {
    fail(400, 'INVALID_REQUEST_ID', 'A stable request ID is required.');
  }
  if (
    !['application', 'balance', 'transfer'].includes(purpose) ||
    (purpose === 'transfer' && (typeof dealId !== 'string' || dealId.length > 160)) ||
    (purpose !== 'transfer' && dealId !== undefined && dealId !== null)
  ) {
    fail(400, 'INVALID_PURPOSE', 'Invalid evidence purpose.');
  }
  if (typeof base64 !== 'string' || base64.length > 87384) {
    fail(413, 'FILE_TOO_LARGE', 'Maximum file size is 64 KiB.');
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > 65536 || bytes.toString('base64') !== base64) {
    fail(400, 'INVALID_ENCODING', 'Invalid file encoding.');
  }
  const ext = fileName.split('.').pop().toLowerCase();
  if (
    !Object.hasOwn(samples, ext) ||
    samples[ext].type !== mimeType ||
    !bytes.equals(samples[ext].bytes)
  ) {
    fail(
      422,
      'SYNTHETIC_FILE_REQUIRED',
      'Use the supplied synthetic PDF or PNG. Real documents are not accepted.'
    );
  }
  return {
    ext,
    purpose,
    requestId,
    dealId: dealId || null,
    digest: hash(JSON.stringify(['upload', ext, purpose, dealId || null])),
  };
}
function permitted(d, a, domain, now = Date.now()) {
  if (a.role === 'admin') {
    // Unsubmitted application evidence remains private even from verification staff.
    if (d.purpose === 'application' && !d.orgId) {
      return false;
    }
    return a.scopes.includes(d.purpose === 'transfer' ? 'review' : 'verify');
  }
  if (a.id !== d.uploader && (!a.orgId || d.orgId !== a.orgId)) {
    return false;
  }
  if (d.purpose === 'application') {
    return true;
  }
  const org = domain.organisations[a.orgId];
  return (
    org?.status === 'VERIFIED' &&
    Number(new Date(org.verification.expiresAt)) > Number(new Date(now))
  );
}
function summary(d) {
  return {
    id: d.id,
    kind: 'evidence',
    title: `Synthetic ${d.purpose} evidence.${d.ext}`,
    purpose: d.purpose,
    resourceId: d.dealId || d.orgId || null,
    createdAt: d.createdAt,
    mimeType: samples[d.ext].type,
  };
}
function list(data, a, now) {
  return (data.extras.files || []).filter(d => permitted(d, a, data.domain, now)).map(summary);
}
function download(data, a, id, now) {
  const document = (data.extras.files || []).find(
    record => record.id === id && permitted(record, a, data.domain, now)
  );
  if (!document) {
    fail(404, 'NOT_FOUND', 'Document not found.');
  }
  return { ...samples[document.ext], name: `synthetic-${document.purpose}-${id}.${document.ext}` };
}
function storeUpload(input, actor, fields, now) {
  if (actor.role !== 'member' || actor.readOnly) {
    fail(403, 'FORBIDDEN', 'This account cannot upload evidence.');
  }
  const { ext, purpose, requestId, dealId, digest } = fields;
  const prior = input.extras.requests.find(
    r => r.requestId === requestId && r.actorId === actor.id
  );
  if (prior) {
    if (prior.digest !== digest) {
      fail(409, 'IDEMPOTENCY_CONFLICT', 'This request ID has already been used.');
    }
    return { data: input, result: prior.result, unchanged: true };
  }
  const org = input.domain.organisations[actor.orgId];
  if (
    purpose !== 'application' &&
    (org?.status !== 'VERIFIED' ||
      Number(new Date(org.verification.expiresAt)) <= Number(new Date(now)))
  ) {
    fail(403, 'VERIFICATION_REQUIRED', 'Active verification is required.');
  }
  if (purpose === 'transfer') {
    const deal = input.domain.deals[dealId];
    if (!deal || ![deal.buyer, deal.seller].includes(actor.orgId)) {
      fail(404, 'NOT_FOUND', 'Deal not found.');
    }
    if (!['CREDITS_REVERIFIED', 'TRANSFER_PENDING'].includes(deal.status)) {
      fail(409, 'NOT_READY', 'Transfer evidence is not requested at this stage.');
    }
  }
  const data = structuredClone(input),
    x = data.extras;
  x.files ||= [];
  if (x.files.filter(d => d.uploader === actor.id).length >= 200) {
    fail(409, 'DOCUMENT_LIMIT', 'Sandbox evidence document limit reached.');
  }
  const row = {
    id: `evidence-${randomUUID()}`,
    uploader: actor.id,
    orgId: actor.orgId,
    purpose,
    dealId,
    ext,
    createdAt: now,
  };
  x.files.push(row);
  const result = { id: row.id, status: 'recorded' };
  x.requests.push({ actorId: actor.id, requestId, digest, result });
  x.audit.push({
    id: randomUUID(),
    actorId: actor.id,
    orgId: actor.orgId,
    type: 'UPLOAD_SYNTHETIC_DOCUMENT',
    resourceId: row.id,
    createdAt: now,
  });
  return { data, result };
}
module.exports = { safeSample, validateUpload, storeUpload, list, download };
