'use strict';

// Keep only an opaque key and input fingerprint in this tab, never unpublished
// announcement/FAQ text. A reload may check a receipt, but never resubmits an edit.
(() => {
  const base = '/api/admin/content/';
  const pathFor = { faq: 'faqs', announcement: 'announcements' };
  function owner() {
    return String(window.__EF_DASHBOARD_USER__?.id || '');
  }
  function prefix() {
    return `nt-content-edit:${encodeURIComponent(owner())}:`;
  }
  function label(kind) {
    return kind === 'faq' ? 'FAQ' : 'announcement';
  }
  async function json(url, opts) {
    const response = await fetch(url, { credentials: 'include', cache: 'no-store', ...opts });
    const data = await response.json().catch(() => null);
    if (!response.ok)
      throw Object.assign(new Error(data?.error || 'The edit could not be confirmed.'), {
        status: response.status,
      });
    if (!data || typeof data !== 'object')
      throw new Error('The server did not return an edit receipt.');
    return data;
  }
  function valid(result, record) {
    return (
      result?.success === true &&
      result.requestId === record.requestId &&
      result.kind === record.kind &&
      result.action === record.action &&
      typeof result.id === 'string' &&
      result.id.length > 0 &&
      (!record.target || record.target === result.id) &&
      typeof result.editRevision === 'string' &&
      result.editRevision.length > 0
    );
  }
  function read(key) {
    const value = sessionStorage.getItem(key);
    return value ? JSON.parse(value) : null;
  }
  function prune(key, id) {
    if (read(key)?.requestId === id) sessionStorage.removeItem(key);
  }
  const busy = new Set();
  async function submit(kind, action, record, data) {
    if (!owner()) throw new Error('Wait until your staff account is confirmed before saving.');
    const target = record?.id || '';
    const key = `${prefix()}${kind}:${action}:${encodeURIComponent(target)}`;
    if (busy.has(key)) throw new Error('This edit is already being saved.');
    busy.add(key);
    try {
      const payload = { ...data, ...(record ? { expectedRevision: record.editRevision } : {}) };
      const bytes = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(JSON.stringify(payload))
      );
      const signature = Array.from(new Uint8Array(bytes), b =>
        b.toString(16).padStart(2, '0')
      ).join('');
      let pending = read(key);
      if (pending && pending.signature !== signature) {
        let earlier = null;
        try {
          earlier = await json(`${base}edit-receipts/${pending.requestId}`);
        } catch (error) {
          if (error.status !== 404) throw error;
        }
        if (valid(earlier, pending)) {
          prune(key, pending.requestId);
          throw new Error(
            'Your earlier change was saved. Review the item before making another change.'
          );
        }
        if (
          !(await AdminShared.showConfirmModal({
            title: 'Submit a different change?',
            message:
              'Your previous edit has no confirmed receipt. It may still finish. Submit this different change?',
            confirmText: 'Submit change',
            cancelText: 'Keep draft',
          }))
        ) {
          throw new Error('New change not submitted.');
        }
        pending = null;
      }
      pending ||= { requestId: crypto.randomUUID(), kind, action, target, signature };
      sessionStorage.setItem(key, JSON.stringify(pending));
      const token = window.__CSRF_TOKEN__ || (await json('/api/v1/csrf-token')).csrfToken;
      if (!token) throw new Error('A secure edit token is unavailable; please retry.');
      let result = null;
      try {
        result = await json(
          `${base}${pathFor[kind]}${target ? `/${encodeURIComponent(target)}` : ''}`,
          {
            method: { create: 'POST', update: 'PUT', delete: 'DELETE' }[action],
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
            body: JSON.stringify({ ...payload, requestId: pending.requestId }),
          }
        );
      } catch (error) {
        if ([400, 403, 404, 409, 428].includes(error.status)) prune(key, pending.requestId);
        throw error;
      }
      if (!valid(result, pending))
        throw new Error(
          'Save not confirmed. Keep this draft and retry, or reload to check its receipt.'
        );
      prune(key, pending.requestId);
      return result;
    } finally {
      busy.delete(key);
    }
  }
  async function recover(onConfirmed) {
    if (!owner()) return;
    const scope = prefix();
    const keys = Object.keys(sessionStorage).filter(key => key.startsWith(scope));
    for (const key of keys) {
      if (busy.has(key)) continue;
      try {
        const pending = read(key);
        if (!pending) continue;
        const result = await json(`${base}edit-receipts/${encodeURIComponent(pending.requestId)}`);
        if (valid(result, pending)) {
          prune(key, pending.requestId);
          onConfirmed(pending.kind, `Earlier ${label(pending.kind)} edit confirmed.`);
        }
      } catch {
        /* An unavailable or unconfirmed receipt is not permission to retry automatically. */
      }
    }
  }
  window.NowTradesContentEdits = { submit, recover };
})();
