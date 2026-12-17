'use strict';

const fs = require('fs');
const path = require('path');
const { profileAssetVersion } = require('../helpers/supplier-profile-asset-fingerprint');
const trustAsset = 'assets/js/pages/supplier-profile-public-polish.js';
const trustUrl = `/${trustAsset}?v=${profileAssetVersion(trustAsset)}`;

describe('supplier public trust asset wiring', () => {
  const root = path.resolve(__dirname, '../..');

  test('loads the public trust correction from an explicitly versioned stable script id', () => {
    const html = fs.readFileSync(path.join(root, 'public/supplier.html'), 'utf8');

    expect(html).toContain(`id="supplier-profile-public-polish-script"`);
    expect(html).toContain(`src="${trustUrl}"`);
    const initAsset = 'assets/js/pages/supplier-init.js';
    expect(html).toContain(`src="/${initAsset}?v=${profileAssetVersion(initAsset)}"`);
  });

  test('supplier init keeps stale public renderers behind the same fail-closed trust boundary', () => {
    const source = fs.readFileSync(
      path.join(root, 'public/assets/js/pages/supplier-init.js'),
      'utf8'
    );

    expect(source).toContain('supplier.verified = emailVerified');
    expect(source).toContain('delete supplier.insurance');
    expect(source).toContain('delete supplier.license');
    expect(source).toContain("document.getElementById('supplier-profile-public-polish-script')");
    expect(source).toContain(`script.src = '${trustUrl}'`);
    expect(
      source.match(/script\.src = '[^']*supplier-profile-public-polish\.js[^']*'/g)
    ).toHaveLength(1);
    expect(source).toMatch(/DATA_IMAGE_RE\.test\(raw\)[\s\S]{0,80}return ''/);
  });

  test('shared verification badge utility never treats generic supplier verified as email proof', () => {
    const source = fs.readFileSync(
      path.join(root, 'public/assets/js/utils/verification-badges.js'),
      'utf8'
    );

    expect(source).not.toMatch(/emailVerified\s*\|\|[^\n]*supplier\.verified/);
    expect(source).not.toMatch(/verifications\?\.email\?\.verified\s*\|\|\s*supplier\.verified/);
  });

  test('admin supplier list fixes permission copy without replacing approval refresh behaviour', () => {
    const source = fs.readFileSync(
      path.join(root, 'public/assets/js/pages/admin-suppliers-health-consistency.js'),
      'utf8'
    );

    expect(source).toContain('originalShowConfirmModal');
    expect(source).toContain('Public calendar publishing still depends on the supplier category');
    expect(source).not.toContain('window.location.reload()');
  });

  test('admin trust diagnostic opens the authorised public preview for unapproved suppliers', () => {
    const source = fs.readFileSync(
      path.join(root, 'public/assets/js/pages/admin-supplier-trust-consistency.js'),
      'utf8'
    );

    expect(source).toContain('supplier.publicProfilePath');
    expect(source).not.toContain('/supplier?id=');
  });
});
