'use strict';

(() => {
  const tools = document.getElementById('nt-faq-tools');
  const search = document.getElementById('faq-search');
  const topic = document.getElementById('faq-topic');
  const status = document.getElementById('faq-results');
  const empty = document.getElementById('faq-no-results');
  const items = [...document.querySelectorAll('#nt-faq-questions .faq-item')];
  if (!tools || !search || !topic || !status || !empty || !items.length) {
    return;
  }

  function filter() {
    const words = search.value.toLocaleLowerCase('en-GB').trim().split(/\s+/).filter(Boolean);
    let visible = 0;
    for (const item of items) {
      const text = item.textContent.toLocaleLowerCase('en-GB');
      item.hidden =
        (topic.value !== '' && item.dataset.category !== topic.value) ||
        !words.every(word => text.includes(word));
      if (!item.hidden) {
        visible += 1;
      }
    }
    empty.hidden = visible > 0;
    status.textContent = `${visible} ${visible === 1 ? 'question' : 'questions'} found`;
  }

  search.addEventListener('input', filter);
  topic.addEventListener('change', filter);
  tools.hidden = false;
  filter();
})();
