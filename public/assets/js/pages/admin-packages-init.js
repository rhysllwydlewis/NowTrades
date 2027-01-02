'use strict';
(function () {
  let currentPackages = [];
  let packagesAvailable = false;
  let allSuppliers = [];
  // Keep pending files and asynchronous callbacks tied to the editor that owns them.
  let activeDraft = {};
  let imageUploadPolicy = null;
  let currentFilter = 'all'; // Track current filter state
  const params = new URLSearchParams(window.location.search);
  const activeOnly = params.get('state') === 'active';
  // Each request returns only the current page and an exact total.
  const PACKAGE_PAGE_SIZE = 50;
  let packagePage = 1;
  let packagePager = null;
  let listGeneration = 0;
  let listSnapshot = '';
  let lastConfirmedWindow = null;
  let searchTimer = null;
  // Set by a link such as /admin-packages?supplierId=… (from the supplier page)
  let supplierFilterId = params.get('supplierId');

  // Gliding to the form is skipped for anyone who has asked their device for less motion
  function scrollToForm() {
    const reduce =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document
      .getElementById('packageFormSection')
      .scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' });
  }

  // Configuration
  const PLACEHOLDER_IMAGE = '/assets/images/placeholders/package-event.svg';

  // Use the shared api() wrapper from AdminShared
  function api(url, method, body) {
    return window.AdminShared.api(url, method || 'GET', body || null);
  }

  function escapeHtml(text) {
    return window.AdminShared ? window.AdminShared.escapeHtml(text) : String(text || '');
  }

  // As in app.js, text escaping alone does not encode quotes in an attribute.
  function escapeAttribute(value) {
    return escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function setListState(message, busy) {
    const container = document.getElementById('packagesContainer');
    const status = document.getElementById('serviceWindowStatus');
    container.setAttribute('aria-busy', String(busy));
    container.inert = !packagesAvailable;
    const pager = container.nextElementSibling;
    if (pager?.classList.contains('admin-pager')) {
      pager.inert = !packagesAvailable;
    }
    status.textContent = message;
    status.hidden = !message;
  }

  function windowQuery(selectedId, preserveSnapshot) {
    const query = new URLSearchParams({
      view: 'editor-window',
      page: String(packagePage),
      filter: currentFilter,
      search: document.getElementById('searchInput').value,
      supplier: supplierFilterId || '',
    });
    if (activeOnly) {
      query.set('state', 'active');
    }
    if (selectedId) {
      query.set('selected', selectedId);
    }
    if (preserveSnapshot && listSnapshot) {
      query.set('snapshot', listSnapshot);
    }
    return query;
  }

  function validWindowCounts(data, requestedPage) {
    return Number.isSafeInteger(data.total) && data.total >= 0 &&
      Number.isSafeInteger(data.baseTotal) && data.baseTotal >= data.total &&
      data.limit === PACKAGE_PAGE_SIZE &&
      data.pages === Math.max(1, Math.ceil(data.total / PACKAGE_PAGE_SIZE)) &&
      typeof data.restarted === 'boolean' &&
      data.page === (data.restarted ? 1 : Math.min(requestedPage, data.pages)) &&
      data.items.length === Math.min(PACKAGE_PAGE_SIZE, data.total - (data.page - 1) * PACKAGE_PAGE_SIZE);
  }

  function validEditorIdentity(row) {
    return row && typeof row === 'object' && !Array.isArray(row) &&
      typeof row.id === 'string' && Boolean(row.id.trim());
  }

  function validWindowRows(rows) {
    if (!Array.isArray(rows)) {
      return false;
    }
    const ids = new Set();
    return rows.every(row => {
      if (!validEditorIdentity(row) || ids.has(row.id)) {
        return false;
      }
      ids.add(row.id);
      return true;
    });
  }

  function confirmedWindow(data, selectedId, requestedPage, requestedSnapshot) {
    return validWindowRows(data?.items) &&
      validWindowCounts(data, requestedPage) &&
      typeof data.snapshot === 'string' && /^[a-f0-9]{64}$/.test(data.snapshot) &&
      data.restarted === Boolean(requestedSnapshot && requestedSnapshot !== data.snapshot) &&
      (data.selected === null || (selectedId && validEditorIdentity(data.selected) && data.selected.id === selectedId));
  }

  async function loadPackages({ resetPage = false, selectedId = '', preserveSnapshot = false } = {}) {
    clearTimeout(searchTimer);
    searchTimer = null;
    if (resetPage) {
      packagePage = 1;
    }
    const generation = ++listGeneration;
    const requestedPage = packagePage;
    const query = windowQuery(selectedId, preserveSnapshot);
    packagesAvailable = false;
    lastConfirmedWindow = null;
    setListState('Loading services…', true);
    try {
      const data = await api(`/api/admin/packages?${query.toString()}`);
      if (generation !== listGeneration) {
        return null;
      }
      if (!confirmedWindow(data, selectedId, requestedPage, query.get('snapshot'))) {
        throw new Error('Service list could not be confirmed');
      }
      currentPackages = data.items;
      packagePage = data.page;
      listSnapshot = data.snapshot;
      packagesAvailable = true;
      lastConfirmedWindow = data;
      renderPackages(data);
      setListState(data.restarted ? 'Services changed. Showing the first page.' : '', false);
      return data;
    } catch (err) {
      if (generation !== listGeneration) {
        return null;
      }
      currentPackages = [];
      packagesAvailable = false;
      lastConfirmedWindow = null;
      setListState('Services could not be loaded. Change a filter or refresh to retry.', false);
      console.error('Failed to load services:', err);
      if (typeof Toast !== 'undefined') {
        Toast.error(`Failed to load services: ${err.message}`);
      }
      return null;
    }
  }

  function queueSearch() {
    // Disable old rows immediately. Even an in-flight response which wins the
    // network race before the debounce ends belongs to the previous filter.
    clearTimeout(searchTimer);
    listGeneration++;
    packagePage = 1;
    packagesAvailable = false;
    lastConfirmedWindow = null;
    setListState('Loading services…', true);
    searchTimer = setTimeout(() => loadPackages({ resetPage: true }), 250);
  }

  function showSupplierFilterNote() {
    const note = document.getElementById('supplierFilterNote');
    if (!note) {
      return;
    }
    note.hidden = !supplierFilterId;
    if (supplierFilterId) {
      const supplier = allSuppliers.find(item => item.id === supplierFilterId);
      document.getElementById('supplierFilterText').textContent =
        `Showing only the services of ${supplier ? supplier.name : 'this trade business'}. `;
    }
  }

  /**
   * Act on the page address once packages and suppliers are loaded:
   *   ?supplierId=ID   only that supplier's packages
   *   ?supplierId=ID&add=1   ...and the Add form open with that supplier chosen
   *   ?id=ID           that package's Edit form
   * @returns {void} Nothing.
   */
  function applyDeepLink([windowResult]) {
    const supplierId = params.get('supplierId');
    const packageId = params.get('id');
    showSupplierFilterNote();
    if (supplierId && params.get('add') === '1') {
      document.getElementById('addPackageBtn').click();
      document.getElementById('packageSupplierId').value = supplierId;
    }
    if (packageId) {
      const status = document.getElementById('linkedServiceStatus');
      if (!windowResult || windowResult !== lastConfirmedWindow) {
        status.textContent = 'This service could not be loaded. Refresh to retry.';
      } else if (!windowResult.selected) {
        status.textContent = 'This service was not found. It may have been deleted.';
      } else {
        openPackageEditor(windowResult.selected);
      }
    }
  }

  async function loadSuppliers() {
    try {
      // Load from MongoDB API
      const data = await api('/api/admin/suppliers');
      allSuppliers = data.items || [];
      populateSupplierSelect();
    } catch (err) {
      console.error('Failed to load suppliers:', err);
    }
  }

  function populateSupplierSelect() {
    const select = document.getElementById('packageSupplierId');
    if (!select) {
      return;
    }

    select.innerHTML = '<option value="">Select a trade business...</option>';
    allSuppliers.forEach(supplier => {
      const option = document.createElement('option');
      option.value = supplier.id;
      option.textContent = supplier.name || 'Unnamed trade business';
      select.appendChild(option);
    });
  }

  function renderPackages({ items, total, baseTotal }) {
    const container = document.getElementById('packagesContainer');
    if (!container) {
      return;
    }

    packagePager =
      packagePager ||
      window.AdminPager.mount({
        after: container,
        onChange(page) {
          if (packagesAvailable) {
            packagePage = page;
            loadPackages({ preserveSnapshot: true });
          }
        },
      });

    if (!items.length) {
      container.innerHTML = '<p class="small">No services found.</p>';
      packagePager.update({ page: 1, size: PACKAGE_PAGE_SIZE, total: 0, noun: 'services' });
      return;
    }
    let html =
      '<table class="table" role="table" aria-label="Services list"><thead role="rowgroup"><tr role="row">';
    html +=
      '<th role="columnheader" scope="col">Image</th><th role="columnheader" scope="col">Title</th><th role="columnheader" scope="col">Price</th><th role="columnheader" scope="col">Status</th><th role="columnheader" scope="col">Actions</th>';
    html += '</tr></thead><tbody role="rowgroup">';

    items.forEach(pkg => {
      html += '<tr role="row">';
      html += `<td role="cell"><img src="${escapeHtml(
        pkg.image || PLACEHOLDER_IMAGE
      )}" class="package-image" alt="Service image" data-fallback-src="${PLACEHOLDER_IMAGE}"></td>`;
      html += `<td role="cell"><strong>${escapeHtml(
        pkg.title || ''
      )}</strong><br><span class="small">${escapeHtml((pkg.description || '').substring(0, 100))}${
        pkg.description && pkg.description.length > 100 ? '...' : ''
      }</span></td>`;
      html += `<td role="cell">${escapeHtml(pkg.price_display || pkg.price || '')}</td>`;
      html += '<td role="cell">';
      html += `<span class="badge ${pkg.approved ? 'badge-yes' : 'badge-no'}">${
        pkg.approved ? 'Approved' : 'Pending'
      }</span> `;
      if (pkg.featured) {
        html += '<span class="badge badge-yes">Featured</span> ';
      }
      if (pkg.isTest) {
        html += '<span class="badge badge-test-data">Test data</span>';
      }
      html += '</td>';
      html += '<td role="cell">';
      const idAttribute = escapeAttribute(pkg.id);
      html += `<button class="ef-cta btn btn-primary btn-small" data-action="editPackage" data-id="${idAttribute}">Edit</button> `;
      html += `<button class="ef-cta btn btn-small ${
        pkg.approved ? 'btn-secondary' : 'btn-primary'
      }" data-action="toggleApproval" data-id="${idAttribute}" data-param="${!pkg.approved}">${
        pkg.approved ? 'Unapprove' : 'Approve'
      }</button> `;
      html += `<button class="ef-cta btn btn-small ${
        pkg.featured ? 'btn-secondary' : 'btn-primary'
      }" data-action="toggleFeatured" data-id="${idAttribute}" data-param="${!pkg.featured}">${
        pkg.featured ? 'Unfeature' : 'Feature'
      }</button> `;
      html += `<button class="ef-cta btn btn-danger btn-small" data-action="deletePackage" data-id="${idAttribute}">Delete</button>`;
      html += '</td>';
      html += '</tr>';
    });

    html += '</tbody></table>';
    container.innerHTML = html;
    packagePager.update({
      page: packagePage,
      size: PACKAGE_PAGE_SIZE,
      total,
      noun: total === baseTotal ? 'services' : 'matching services',
    });
  }

  async function loadImageUploadPolicy() {
    const input = document.getElementById('imageFileInput');
    const label = document.getElementById('serviceImagePolicy');
    try {
      const { policy } = await api('/api/admin/packages/image-upload-policy');
      if (!Array.isArray(policy?.allowedTypes) || !policy.allowedTypes.length ||
          !policy.allowedTypes.every(type => typeof type === 'string' && type.startsWith('image/')) ||
          !Array.isArray(policy.allowedFormats) || policy.allowedFormats.length !== policy.allowedTypes.length ||
          !policy.allowedFormats.every(format => typeof format === 'string' && format.trim()) ||
          !Number.isSafeInteger(policy.maxBytes) || policy.maxBytes <= 0) {
        throw new Error('Upload policy unavailable');
      }
      imageUploadPolicy = policy;
      input.accept = policy.allowedTypes.join(',');
      input.disabled = false;
      document.getElementById('imageUploadZone').setAttribute('aria-disabled', 'false');
      document.getElementById('changeImageBtn').disabled = false;
      label.textContent = `Supports: ${policy.allowedFormats.join(', ')} (max ${policy.maxBytes / 1024 / 1024}MB)`;
    } catch {
      label.textContent = 'Image upload unavailable. Refresh to retry.';
    }
  }

  function resetImageSelectionError() {
    delete activeDraft.imageSelectionError;
    const status = document.getElementById('serviceImageSelectionStatus');
    status.textContent = '';
    status.hidden = true;
    document.getElementById('serviceImageKeepBtn').hidden = true;
  }

  function refuseImageSelection(message) {
    activeDraft.imageSelectionError = message;
    const status = document.getElementById('serviceImageSelectionStatus');
    status.textContent = message;
    status.hidden = false;
    const keepButton = document.getElementById('serviceImageKeepBtn');
    keepButton.textContent = activeDraft.file ? 'Keep selected image' : 'Keep image unchanged';
    keepButton.hidden = false;
    document.getElementById('imageFileInput').value = '';
    notifyError(message);
  }

  function setupImageUpload() {
    const uploadZone = document.getElementById('imageUploadZone');
    const fileInput = document.getElementById('imageFileInput');
    const changeBtn = document.getElementById('changeImageBtn');

    // Click to upload
    uploadZone.addEventListener('click', e => {
      if (imageUploadPolicy && e.target !== changeBtn && !changeBtn.contains(e.target)) {
        fileInput.click();
      }
    });

    uploadZone.addEventListener('keydown', event => {
      if (event.target !== uploadZone || !['Enter', ' '].includes(event.key)) {
        return;
      }
      event.preventDefault();
      if (imageUploadPolicy && !event.repeat) {
        fileInput.click();
      }
    });

    // File input change
    fileInput.addEventListener('change', e => {
      const file = e.target.files[0];
      if (file) {
        handleImageFile(file);
      }
    });

    // Drag and drop
    uploadZone.addEventListener('dragover', e => {
      e.preventDefault();
      if (!imageUploadPolicy) {
        return;
      }
      uploadZone.style.borderColor = '#3b82f6';
      uploadZone.style.background = '#eff6ff';
    });

    uploadZone.addEventListener('dragleave', e => {
      e.preventDefault();
      if (!imageUploadPolicy) {
        return;
      }
      uploadZone.style.borderColor = '#d4d4d8';
      uploadZone.style.background = '#fafafa';
    });

    uploadZone.addEventListener('drop', e => {
      e.preventDefault();
      if (!imageUploadPolicy) {
        return;
      }
      uploadZone.style.borderColor = '#d4d4d8';
      uploadZone.style.background = '#fafafa';

      const file = e.dataTransfer.files[0];
      if (file) {
        handleImageFile(file);
      }
    });

    document.getElementById('serviceImageKeepBtn').addEventListener('click', resetImageSelectionError);

    // Change image button
    changeBtn.addEventListener('click', e => {
      e.stopPropagation();
      fileInput.click();
    });
  }

  /**
   * Validate and preview selected image file
   * @param {File} file - The selected image file
   *
   * Validates:
   * - File type and size must match the server-provided image policy
   *
   * On success:
   * - Keeps the file with the editor that selected it
   * - Creates and displays a preview using FileReader
   */
  function handleImageFile(file) {
    if (!imageUploadPolicy) {
      refuseImageSelection('Image upload unavailable. Refresh to retry.');
      return;
    }
    if (!imageUploadPolicy.allowedTypes.includes(file.type)) {
      refuseImageSelection(`Select ${imageUploadPolicy.allowedFormats.join(', ')}.`);
      return;
    }
    if (!file.size || file.size > imageUploadPolicy.maxBytes) {
      refuseImageSelection(`Select a non-empty image no larger than ${imageUploadPolicy.maxBytes / 1024 / 1024}MB.`);
      return;
    }
    resetImageSelectionError();

    const draft = activeDraft;
    draft.file = file;

    // Show preview
    const reader = new FileReader();
    reader.addEventListener('load', e => {
      if (draft !== activeDraft || file !== draft.file) {
        return;
      }
      const placeholder = document.getElementById('uploadPlaceholder');
      const preview = document.getElementById('imagePreview');
      const previewImage = document.getElementById('previewImage');

      previewImage.src = e.target.result;
      placeholder.style.display = 'none';
      preview.hidden = false;
    });
    reader.readAsDataURL(file);
  }

  function setEditingIdentity(pkg) {
    document.getElementById('formTitle').textContent = 'Edit Service';
    document.getElementById('packageId').value = pkg.id;

    // Hide the dropdown and show read-only supplier name
    const supplierSelect = document.getElementById('packageSupplierId');
    const supplierReadOnly = document.getElementById('supplierReadOnly');
    const supplierReadOnlyName = document.getElementById('supplierReadOnlyName');
    const supplierReadOnlyId = document.getElementById('supplierReadOnlyId');

    supplierSelect.style.display = 'none';
    supplierSelect.removeAttribute('required');

    // Find the supplier name from allSuppliers
    const supplier = allSuppliers.find(s => s.id === pkg.supplierId);
    const supplierName = supplier ? supplier.name : 'Unknown trade business';

    supplierReadOnlyName.textContent = supplierName;
    supplierReadOnlyId.value = pkg.supplierId || '';
    supplierReadOnly.classList.remove('hidden');
  }

  /**
   * Load package data into the edit form
   * @param {string} id - Package ID
   *
   * Populates form fields with package data including:
   * - All text fields (title, description, price, etc.)
   * - Image preview if package has an existing image
   * - Shows supplier name as read-only (not editable)
   *
   * Note: When editing, if user doesn't upload a new image,
   * the existing URL will be used to preserve the image.
   */
  window.editPackage = function (id) {
    const pkg = packagesAvailable && currentPackages.find(p => p.id === id);
    if (!pkg) {
      if (typeof Toast !== 'undefined') {
        Toast.error('Service not found');
      }
      return;
    }
    openPackageEditor(pkg);
  };

  function openPackageEditor(pkg) {
    activeDraft = { imageUrl: pkg.image };
    resetImageSelectionError();
    document.getElementById('imageFileInput').value = '';
    setEditingIdentity(pkg);
    document.getElementById('packageTitle').value = pkg.title || '';
    document.getElementById('packageDescription').value = pkg.description || '';
    document.getElementById('packagePrice').value = pkg.price_display || pkg.price || '';
    document.getElementById('packageImage').value = pkg.image || '';
    document.getElementById('packageApproved').checked = Boolean(pkg.approved);
    document.getElementById('packageFeatured').checked = Boolean(pkg.featured);

    const preview = document.getElementById('imagePreview');
    const previewImage = document.getElementById('previewImage');
    preview.hidden = !pkg.image;
    document.getElementById('uploadPlaceholder').style.display = pkg.image ? 'none' : 'block';
    if (pkg.image) {
      previewImage.src = pkg.image;
    } else {
      previewImage.removeAttribute('src');
    }

    document.getElementById('packageFormSection').style.display = 'block';
    scrollToForm();
  }

  function requireServiceReceipt(receipt, id, expected = {}, created = false) {
    const pkg = receipt?.package;
    const confirmed =
      receipt?.success === true &&
      typeof receipt.changed === 'boolean' &&
      receipt.outcome === (receipt.changed ? 'changed' : 'skipped') &&
      typeof pkg?.id === 'string' &&
      pkg.id &&
      (!id || pkg.id === id) &&
      (!created || receipt.changed);
    if (!confirmed) {
      throw new Error('Service change was not confirmed.');
    }
    for (const [key, value] of Object.entries(expected)) {
      if (key === 'price_display') {
        const price = String(value ?? '')
          .trim()
          .slice(0, 60);
        if (pkg.price_display !== price || pkg.price !== price) {
          throw new Error('Saved service price was not confirmed.');
        }
      } else if (
        key === 'image'
          ? pkg[key] !== String(value).trim() && pkg[key] !== value
          : pkg[key] !== value
      ) {
        throw new Error('Saved service details were not confirmed.');
      }
    }
    return receipt;
  }

  async function setServiceFlag(id, field, value, path, message) {
    try {
      const receipt = requireServiceReceipt(
        await api(`/api/admin/packages/${encodeURIComponent(id)}/${path}`, 'POST', {
          [field]: value,
        }),
        id,
        { [field]: value }
      );
      const text = receipt.changed ? message : 'Service already in the requested state';
      if (typeof Toast !== 'undefined') {Toast.success(text);}
      else {window.AdminShared?.showToast(text, 'success');}
      await loadPackages();
    } catch (err) {
      notifyError(`Failed to update service: ${err.message}`);
    }
  }

  window.toggleApproval = async function (id, approved) {
    await setServiceFlag(
      id,
      'approved',
      approved,
      'approve',
      approved ? 'Service approved' : 'Service unapproved'
    );
  };

  window.toggleFeatured = async function (id, featured) {
    await setServiceFlag(
      id,
      'featured',
      featured,
      'feature',
      featured ? 'Service featured' : 'Service unfeatured'
    );
  };

  window.deletePackage = async function (id) {
    if (typeof Modal !== 'undefined') {
      const modal = new Modal({
        title: 'Delete Service',
        content:
          '<p>Are you sure you want to delete this service? This action cannot be undone.</p>',
        confirmText: 'Delete',
        cancelText: 'Cancel',
        async onConfirm() {
          try {
            await api(`/api/admin/packages/${id}`, 'DELETE');
            if (typeof Toast !== 'undefined') {
              Toast.success('Service deleted successfully');
            }
            await loadPackages();
          } catch (err) {
            if (typeof Toast !== 'undefined') {
              Toast.error(`Failed to delete service: ${err.message}`);
            }
          }
        },
      });
      modal.show();
    } else {
      const confirmed = await (window.AdminShared?.showConfirmModal
        ? window.AdminShared.showConfirmModal({
            title: 'Delete Service',
            message: 'Are you sure you want to delete this service? This action cannot be undone.',
            confirmText: 'Delete',
          })
        : Promise.resolve(true));
      if (!confirmed) {
        return;
      }
      api(`/api/admin/packages/${id}`, 'DELETE')
        .then(() => {
          if (window.AdminShared?.showToast) {
            window.AdminShared.showToast('Service deleted successfully', 'success');
          }
          return loadPackages();
        })
        .catch(err => {
          if (window.AdminShared?.showToast) {
            window.AdminShared.showToast(`Failed to delete service: ${err.message}`, 'error');
          }
        });
    }
  };

  // Add Package Button
  document.getElementById('addPackageBtn').addEventListener('click', () => {
    document.getElementById('formTitle').textContent = 'Add Service';
    document.getElementById('packageForm').reset();
    document.getElementById('packageId').value = '';
    activeDraft = {};
    resetImageSelectionError();

    // Show the dropdown and hide read-only supplier display
    const supplierSelect = document.getElementById('packageSupplierId');
    const supplierReadOnly = document.getElementById('supplierReadOnly');

    supplierSelect.style.display = 'block';
    supplierSelect.setAttribute('required', 'required');
    supplierReadOnly.classList.add('hidden');

    // Reset image preview
    const placeholder = document.getElementById('uploadPlaceholder');
    const preview = document.getElementById('imagePreview');
    placeholder.style.display = 'block';
    preview.hidden = true;

    document.getElementById('packageFormSection').style.display = 'block';
    scrollToForm();
  });

  // Cancel Form Button
  document.getElementById('cancelFormBtn').addEventListener('click', () => {
    document.getElementById('packageFormSection').style.display = 'none';
    document.getElementById('packageForm').reset();
    activeDraft = {};
  });

  /** The supplier a package belongs to: the hidden input when editing, the dropdown when creating. */
  function readSupplierId(isEditing) {
    return document.getElementById(isEditing ? 'supplierReadOnlyId' : 'packageSupplierId').value;
  }

  /** The fields of the package form, as the admin API takes them. */
  function readPackageData(supplierId) {
    return {
      supplierId,
      title: document.getElementById('packageTitle').value,
      description: document.getElementById('packageDescription').value,
      price_display: document.getElementById('packagePrice').value,
      approved: document.getElementById('packageApproved').checked,
      featured: document.getElementById('packageFeatured').checked,
    };
  }

  /** Shows an error toast with whichever notifier the page has. */
  function notifyError(message) {
    if (typeof Toast !== 'undefined') {
      Toast.error(message);
    } else if (window.AdminShared?.showToast) {
      window.AdminShared.showToast(message, 'error');
    }
  }

  /**
   * The message for a refused image upload. When the server says what file type it saw, the message
   * says what was detected and what is allowed.
   */
  function uploadErrorMessage(errorData) {
    const fallback = errorData.error || 'Failed to upload image';
    const details = errorData.details;
    if (!details?.detectedType || !Array.isArray(details.allowedFormats)) {
      return fallback;
    }
    const allowed = details.allowedFormats.join(', ');
    if (details.detectedType === 'unknown') {
      return `Could not detect file type. The file may be corrupted. Allowed formats: ${allowed}`;
    }
    if (details.detectedType === 'error') {
      return `File type detection failed. The file may be corrupted or in an unsupported format. Allowed formats: ${allowed}`;
    }
    if (details.detectedType !== 'invalid') {
      return `Invalid file type. Detected: ${details.detectedType}. Allowed: ${allowed}`;
    }
    return fallback;
  }

  /** Makes sure a CSRF token is on the page for the multipart upload. */
  async function ensureCsrfToken() {
    if (window.__CSRF_TOKEN__) {
      return;
    }
    const csrfResponse = await fetch('/api/v1/csrf-token', { credentials: 'include' });
    const csrfData = await csrfResponse.json();
    window.__CSRF_TOKEN__ = csrfData.csrfToken;
  }

  /** Uploads the chosen file for a package and returns its stored URL. Throws what the server said. */
  async function uploadPackageImage(packageId, file) {
    const formData = new FormData();
    formData.append('image', file);
    const uploadResponse = await fetch(`/api/v1/admin/packages/${packageId}/image`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': window.__CSRF_TOKEN__ },
      credentials: 'include',
      body: formData,
    });
    if (!uploadResponse.ok) {
      throw new Error(uploadErrorMessage(await uploadResponse.json()));
    }
    const uploadData = await uploadResponse.json();
    if (
      uploadData.ok !== true ||
      typeof uploadData.imageUrl !== 'string' ||
      !uploadData.imageUrl ||
      uploadData.package?.image !== uploadData.imageUrl
    ) {
      throw new Error('Image upload was not confirmed.');
    }
    return requireServiceReceipt(uploadData, packageId, { image: uploadData.imageUrl });
  }

  /** Saves a package whose image is a file the admin chose, which can only be uploaded once it exists. */
  async function saveWithUploadedFile(id, isEditing, packageData, draft) {
    const file = draft.file;
    await ensureCsrfToken();
    let packageId = id;
    // A new package is created first, with the placeholder, so the upload has somewhere to go.
    if (!isEditing) {
      packageData.image = PLACEHOLDER_IMAGE;
      const createResponse = requireServiceReceipt(
        await api('/api/admin/packages', 'POST', packageData),
        null,
        packageData,
        true
      );
      packageId = createResponse.package.id;
      draft.createdId = packageId;
      if (activeDraft === draft) {
        setEditingIdentity(createResponse.package);
      }
    }
    const uploadReceipt = await uploadPackageImage(packageId, file);
    const imageUrl = uploadReceipt.imageUrl;
    // The upload endpoint has already stored this image. If the metadata PUT fails,
    // retry that PUT with the confirmed URL rather than uploading a second gallery item.
    draft.imageUrl = imageUrl;
    draft.imageAttachmentConfirmed = true;
    if (draft.file === file) {
      delete draft.file;
    }
    // An edited package is updated with the new image URL; a new one already has it from the upload.
    if (isEditing) {
      packageData.image = imageUrl;
      const editReceipt = requireServiceReceipt(
        await api(`/api/admin/packages/${encodeURIComponent(id)}`, 'PUT', packageData),
        id,
        packageData
      );
      return { changed: uploadReceipt.changed || editReceipt.changed };
    }
    return { changed: true };
  }

  /** Saves a package whose image is a URL, the one already on it, or the placeholder. */
  async function saveWithImageUrl(id, isEditing, packageData) {
    const typedUrl = document.getElementById('packageImage').value;
    packageData.image = activeDraft.imageUrl || typedUrl || PLACEHOLDER_IMAGE;
    if (isEditing) {
      return requireServiceReceipt(
        await api(`/api/admin/packages/${encodeURIComponent(id)}`, 'PUT', packageData),
        id,
        packageData
      );
    } else {
      return requireServiceReceipt(
        await api('/api/admin/packages', 'POST', packageData),
        null,
        packageData,
        true
      );
    }
  }

  document.getElementById('packageForm').addEventListener('submit', async e => {
    e.preventDefault();

    const saveBtn = document.getElementById('savePackageBtn');
    if (saveBtn.disabled) {
      return;
    }
    const draft = activeDraft;
    if (draft.imageSelectionError) {
      notifyError('Choose a supported image or keep the previous image before saving.');
      return;
    }
    const id = document.getElementById('packageId').value;
    const isEditing = Boolean(id);

    const supplierId = readSupplierId(isEditing);
    if (!supplierId) {
      if (typeof Toast !== 'undefined') {
        Toast.error('Please select a trade business');
      }
      return;
    }

    const packageData = readPackageData(supplierId);

    try {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';

      const receipt = draft.file
        ? await saveWithUploadedFile(id, isEditing, packageData, draft)
        : await saveWithImageUrl(id, isEditing, packageData);
      const message = receipt.changed
        ? isEditing
          ? 'Service updated successfully'
          : 'Service created successfully'
        : 'Service details unchanged';
      if (typeof Toast !== 'undefined') {Toast.success(message);}
      else {window.AdminShared?.showToast(message, 'success');}

      if (draft === activeDraft) {
        document.getElementById('packageFormSection').style.display = 'none';
        document.getElementById('packageForm').reset();
        activeDraft = {};
      }
      await loadPackages();
    } catch (err) {
      if (!isEditing && draft.createdId) {
        notifyError(`Service created, but the image upload was not confirmed. ${err.message}`);
        await loadPackages();
      } else if (draft.imageAttachmentConfirmed && !draft.file) {
        notifyError(`Service image saved, but other details were not confirmed. Your draft is retained. ${err.message}`);
        await loadPackages();
      } else {
        notifyError(`Failed to save service: ${err.message}`);
      }
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save Service';
    }
  });

  // Search functionality
  document.getElementById('searchInput').addEventListener('input', queueSearch);

  // Test data filter functionality
  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      const chosen = e.currentTarget;
      currentFilter = chosen.getAttribute('data-filter');

      // Update button styles, and tell assistive technology which one is chosen
      document.querySelectorAll('.filter-btn').forEach(b => {
        b.classList.remove('active');
        b.setAttribute('aria-pressed', 'false');
      });
      chosen.classList.add('active');
      chosen.setAttribute('aria-pressed', 'true');

      loadPackages({ resetPage: true });
    });
  });

  // Initialize function to set up the page
  function initializePage() {
    if (activeOnly) {
      document.getElementById('servicesListHeading').textContent = 'Active Services';
      document.getElementById('activeServicesNote').hidden = false;
    }
    setupImageUpload();
    loadImageUploadPolicy();
    // Both lists are needed before a link from another page can pick a supplier or a package
    Promise.all([loadPackages({ selectedId: params.get('id') || '' }), loadSuppliers()]).then(applyDeepLink);

    const clearSupplierFilter = document.getElementById('supplierFilterClear');
    if (clearSupplierFilter) {
      clearSupplierFilter.addEventListener('click', () => {
        supplierFilterId = null;
        showSupplierFilterNote();
        loadPackages({ resetPage: true });
      });
    }

    // Event delegation for dynamically created buttons
    document.body.addEventListener('click', e => {
      const target = e.target;
      if (target.tagName !== 'BUTTON') {
        return;
      }

      const action = target.getAttribute('data-action');
      if (!action) {
        return;
      }

      const id = target.getAttribute('data-id');
      const param = target.getAttribute('data-param');
      if (!packagesAvailable) {
        return;
      }

      switch (action) {
        case 'editPackage':
          if (id) {
            editPackage(id);
          }
          break;
        case 'toggleApproval':
          if (id && param !== null) {
            toggleApproval(id, param === 'true');
          }
          break;
        case 'toggleFeatured':
          if (id && param !== null) {
            toggleFeatured(id, param === 'true');
          }
          break;
        case 'deletePackage':
          if (id) {
            deletePackage(id);
          }
          break;
        default:
          break;
      }
    });

    // Back to dashboard button
    document.getElementById('backToDashboard')?.addEventListener('click', () => {
      location.href = '/admin';
    });
  }

  // Initialize when DOM is ready (since this is a module script, it's automatically deferred)
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializePage);
  } else {
    initializePage();
  }
})();
