'use strict';

// Keep the existing owner-checked export available without displaying personal records.
(async () => {
  const panel = document.getElementById('previous-lists');
  const status = document.getElementById('previous-lists-status');
  try {
    const response = await fetch('/api/v1/me/plans', {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new Error('Could not load projects');
    }
    const { plans } = await response.json();
    const list = panel.querySelector('ul');
    plans.forEach((project, index) => {
      const records = Array.isArray(project.guestList) ? project.guestList : project.guests;
      if (!project.id || !Array.isArray(records) || !records.length) {
        return;
      }
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = `/api/v1/me/plans/${encodeURIComponent(project.id)}/guests/export.csv`;
      link.textContent = `Download ${project.name || `list ${index + 1}`} (CSV)`;
      item.append(link);
      list.append(item);
    });
    panel.hidden = !list.childElementCount;
  } catch {
    status.textContent = 'Could not check for previous lists. Refresh the page to try again.';
  }
})();
