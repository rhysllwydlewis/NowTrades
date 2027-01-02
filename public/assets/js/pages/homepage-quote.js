import QuoteRequestModal from '../components/quote-request-modal.js?v=1294e768f737';

// Reuse the profile form's CSRF, retry and response handling without mounting a second modal.
const transport = new QuoteRequestModal();
const form = document.getElementById('nt-brief');
const fields = form.elements;
const steps = Array.from(form.querySelectorAll('fieldset'));
const recipients = document.getElementById('nt-recipients');
const statusLine = document.getElementById('nt-brief-status');
const more = form.querySelector('[data-more]');
const reset = form.querySelector('[data-reset]');
const choices = new Map();
let stage = 0;
let page = 0;
let pending = false;
let lastSearch = null;
let refreshOnReturn = false;
const searchTrade = document.getElementById('nt-category');
const searchArea = document.getElementById('nt-location');
const next = steps[1].querySelector('[type="submit"]');

function showStep(index) {
  stage = index;
  steps.forEach((step, i) => {
    step.disabled = i !== stage;
    step.hidden = step.disabled;
    // Enter should submit the visible step, never the first hidden submit button.
    step.querySelector('.nt-button').type = step.disabled ? 'button' : 'submit';
  });
  statusLine.textContent = '';
  reset.hidden = stage !== steps.length;
  if (location.hash === '#request-quotes') {
    form.querySelector('h3').focus({ preventScroll: true });
    form.scrollIntoView({ block: 'start' });
  }
}

function clearMatches() {
  page = 0;
  choices.clear();
  recipients.replaceChildren();
  document.getElementById('nt-confirm-list').textContent = '';
  document.getElementById('nt-review-job').textContent = '';
  document.getElementById('nt-matches').textContent = '';
}

function reveal() {
  if (location.hash !== '#request-quotes') {
    return;
  }
  if (pending) {
    refreshOnReturn = true;
    return;
  }
  // Keep edits made in the brief unless the corresponding search field has changed.
  const trade = searchTrade.value;
  const area = searchArea.value.trim();
  if (!lastSearch || lastSearch.trade !== trade || lastSearch.area !== area) {
    if (lastSearch?.trade !== trade) {
      fields.trade.value = trade;
    }
    if (lastSearch?.area !== area) {
      fields.area.value = area;
    }
    lastSearch = { trade, area };
    clearMatches();
    showStep(0);
    return;
  }
  form.querySelector('h3').focus({ preventScroll: true });
  form.scrollIntoView({ block: 'start' });
}

function selected() {
  return Array.from(recipients.querySelectorAll(':checked'), box => choices.get(box.value));
}

function addMatch(trade) {
  const published = trade?.approved === true ||
    (trade?.approved === undefined && trade?.publicProfilePath);
  if (
    !published || trade.isTest || trade.ownershipStatus === 'unclaimed' ||
    !trade.ownerUserId || !trade.name || typeof trade.id !== 'string' || !trade.id ||
    choices.has(trade.id) || trade.category !== fields.trade.value
  ) {
    return;
  }
  choices.set(trade.id, trade);
  const row = document.createElement('div');
  const label = document.createElement('label');
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.value = trade.id;
  const parts = [trade.name, trade.location];
  if (Number.isFinite(trade.distanceMiles)) {
    parts.push(`about ${trade.distanceMiles} mi`);
  }
  label.append(box, parts.filter(Boolean).join(' · '));
  row.append(label);
  const href = window.EventFlowSupplierLink?.supplierProfileHref(trade);
  if (href && href !== '/suppliers') {
    const link = document.createElement('a');
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'View profile ↗';
    link.setAttribute('aria-label', `View ${trade.name} in a new tab`);
    row.append(link);
  }
  recipients.append(row);
}

async function findMatches(nextPage) {
  const params = new URLSearchParams({ category: fields.trade.value, page: nextPage, limit: 20 });
  const area = fields.area.value.trim();
  if (!area) {
    throw new Error('Enter your town or full postcode.');
  }
  const code = area.toUpperCase().replace(/\s/g, '');
  if (/^(?:GIR0AA|[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2})$/.test(code)) {
    params.set('postcode', code);
    params.set('maxDistance', 25);
    params.set('sortBy', 'distance');
  } else {
    params.set('location', area);
  }
  const result = await fetch(`/api/v2/search/suppliers?${params}`, {
    cache: 'no-store',
    ...(typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(15000) } : {}),
  });
  if (result.status === 422) {
    throw new Error('Check the postcode or try your town instead.');
  }
  if (!result.ok) {
    throw new Error('Unable to check for matches. Please try again.');
  }
  const { data } = (await result.json()) || {};
  if (!Array.isArray(data?.results)) {
    throw new Error('Unable to check for matches. Please try again.');
  }
  if (nextPage === 1) {
    clearMatches();
  }
  data.results.forEach(addMatch);
  page = nextPage;
  const { pages, total = 0, limit = 20 } = data.pagination || {};
  more.hidden = Number.isInteger(pages) ? page >= pages : page * limit >= total;
  next.disabled = !choices.size;
  if (!choices.size && more.hidden) {
    showStep(0);
    statusLine.textContent = 'No matching businesses can receive requests here yet. Try a nearby town or another trade. Nothing has been sent. ';
    const plan = document.createElement('a');
    plan.href = '/start';
    plan.textContent = 'Plan your project';
    statusLine.append(plan);
    return;
  }
  document.getElementById('nt-matches').textContent =
    `${fields.trade.value} · ${area} — choose up to 10 businesses. Only those you select will receive your details.`;
  if (stage !== 1) {
    showStep(1);
  }
  statusLine.textContent = choices.size
    ? `${choices.size} available so far.`
    : 'No businesses on this page can receive requests. Show more results or change your search.';
}

async function compress(file) {
  if (file.size > 10 * 1024 * 1024 || !['image/jpeg','image/png','image/webp'].includes(file.type)) {
    throw new Error('Choose a JPEG, PNG or WebP photo up to 10 MB.');
  }
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) {
    throw new Error('One of your photos could not be opened. Replace it and try again.');
  }
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 960 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.82, 0.65, 0.45]) {
      const body = canvas.toDataURL('image/jpeg', quality).split(',')[1];
      if (body && body.length <= 240000) {
        return body;
      }
    }
    throw new Error('Please use a smaller photo.');
  } finally {
    bitmap.close();
  }
}

async function submitJob() {
  const photos = [];
  if (fields.pictures.files.length > 3) {
    throw new Error('Choose no more than three photos.');
  }
  if (fields.name.value.trim().length < 2 || !fields.notes.value.trim()) {
    throw new Error('Please give your name and describe the work.');
  }
  for (const file of fields.pictures.files) {
    try {
      photos.push(await compress(file));
    } catch (error) {
      if (error.name === 'Error') {
        throw error;
      }
      throw new Error('Unable to prepare that photo. Replace or remove it and try again.');
    }
  }
  const suppliers = selected().map(({ id, name, category }) => ({
    supplierId: id,
    supplierName: name,
    category,
  }));
  const payload = { suppliers, location: fields.area.value.trim() };
  for (const key of ['eventType','eventDate','notes','budget','name','email','phone']) {
    payload[key] = fields[key].value.trim();
  }
  if (photos.length) {
    payload.photos = photos;
  }
  const request = await transport.withIdempotencyKey(payload);
  await QuoteRequestModal.sendQuote(request);
  transport.pendingSubmission = null;
  form.reset();
  clearMatches();
  lastSearch = null;
  showStep(3);
  statusLine.textContent = `Request sent to ${suppliers.map(s => s.supplierName).join(', ')}. Look out for replies by email or phone.`;
}

function reviewSelection() {
  const trades = selected();
  if (!trades.length || trades.length > 10) {
    throw new Error('Select between one and ten businesses.');
  }
  document.getElementById('nt-review-job').textContent = [
    fields.trade.value, fields.eventType.value, fields.area.value, fields.eventDate.value,
  ].filter(Boolean).join(' · ');
  document.getElementById('nt-confirm-list').textContent =
    `Your job details, photos and contact information will be shared with ${trades.map(t => t.name).join(', ')}.`;
  showStep(2);
}

async function runStep(action) {
  if (pending) {
    return;
  }
  pending = true;
  const current = steps[stage];
  current.disabled = true;
  form.setAttribute('aria-busy', 'true');
  statusLine.textContent = stage === 2 ? 'Sending request…' : 'Checking local businesses…';
  try {
    await action();
  } catch (error) {
    if (['TimeoutError', 'AbortError', 'TypeError', 'SyntaxError'].includes(error.name)) {
      statusLine.textContent = stage === 2
        ? 'We could not confirm delivery. Check for a reply before sending again.'
        : 'Unable to check for matches. Please try again.';
    } else {
      statusLine.textContent = error.message || 'Please try again.';
    }
    statusLine.focus();
  } finally {
    current.disabled = current !== steps[stage];
    pending = false;
    form.removeAttribute('aria-busy');
    if (refreshOnReturn) {
      refreshOnReturn = false;
      if (stage !== steps.length) {
        reveal();
      }
    }
  }
}

for (const option of searchTrade.options) {
  if (option.value) {
    fields.trade.add(new Option(option.text, option.value));
  }
}
form.addEventListener('submit', event => {
  event.preventDefault();
  const actions = [() => findMatches(1), reviewSelection, submitJob];
  if (actions[stage]) {
    runStep(actions[stage]);
  }
});
more.addEventListener('click', () => runStep(() => findMatches(page + 1)));
reset.addEventListener('click', reveal);
function previousStep() {
  showStep(stage - 1);
}
for (const back of form.querySelectorAll('[data-back]')) {
  back.addEventListener('click', previousStep);
}
form.hidden = false;
document.getElementById('nt-brief-fallback').hidden = true;
window.addEventListener('hashchange', reveal);
reveal();
