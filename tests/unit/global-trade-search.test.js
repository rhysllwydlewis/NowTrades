'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

describe('global trade search', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../public/assets/js/search.js'), 'utf8');
  const sandbox = vm.createContext({ document: { addEventListener: jest.fn() } });
  const GlobalSearch = vm.runInContext(`${source}\nGlobalSearch;`, sandbox);

  test('uses the category query for both typeahead and full search', () => {
    const suggestion = {
      text: 'Heating & Gas',
      type: 'category',
      url: '/suppliers?category=Heating%20%26%20Gas',
    };
    expect(GlobalSearch.tradeSuggestions('HEATING')).toEqual([suggestion]);
    expect(GlobalSearch.prototype.performSearch('HEATING')).toEqual([
      { title: suggestion.text, url: suggestion.url },
    ]);
  });

  test('keeps the named project tools searchable and shows no invented business matches', () => {
    expect(GlobalSearch.prototype.performSearch('project budget')).toEqual([
      { title: 'Project budget', url: '/budget' },
    ]);
    expect(GlobalSearch.prototype.performSearch('definitely not a named business')).toEqual([]);
  });
});
