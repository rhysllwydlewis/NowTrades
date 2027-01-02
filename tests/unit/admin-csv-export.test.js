'use strict';

const { escapeCell, serialize } = require('../../public/assets/js/utils/admin-csv-export');
const { escapeCsvCell, serializeCsv } = require('../../utils/csv');

const punctuation = ['Cŵm, "Heating"', 'Tag; "double", comma', 'First\r\nSecond', '', 60, null];

test.each(punctuation)('browser CSV cell matches the server quoting convention for %j', value => {
  expect(escapeCell(value)).toBe(escapeCsvCell(value));
});

test('browser trade CSV preserves UTF-8 punctuation and row boundaries', () => {
  const headers = ['Trade', 'Tags', 'Score'];
  const rows = [
    [punctuation[0], `${punctuation[1]}\nSecond`, 60],
    ['Other', '', 0],
  ];
  expect(serialize(headers, rows)).toBe(serializeCsv(headers, rows));
});
