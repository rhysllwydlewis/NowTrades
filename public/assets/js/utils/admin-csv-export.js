/* Browser CSV export utilities. Match the existing server CSV cell conventions. */
'use strict';
(function () {
  function startsWithFormula(value) {
    for (const character of value) {
      const codePoint = character.codePointAt(0);
      if (codePoint > 32 && codePoint !== 127) {
        return '=+@-'.includes(character);
      }
    }
    return false;
  }

  function escapeCell(value) {
    const raw = String(value ?? '');
    let text = raw.replace(/\r\n?/g, '\n');
    if (/^[\t\r]/.test(raw) || startsWithFormula(text)) {
      text = `'${text}`;
    }
    return `"${text.replace(/"/g, '""')}"`;
  }

  function serialize(headers, rows) {
    return `\uFEFF${[headers, ...rows].map(row => row.map(escapeCell).join(',')).join('\r\n')}`;
  }

  function saveBlob(blob, filename) {
    if (!blob || !blob.size) {
      throw new Error('The export response was empty');
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.hidden = true;
    try {
      document.body.appendChild(link);
      link.click();
    } finally {
      link.remove();
      // Allow the browser to start the download before revoking the URL.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  const api = { escapeCell, serialize, saveBlob };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.AdminCsvExport = api;
  }
})();
