'use strict';

const fs = require('fs');
const { read } = require('../../store');

describe('strict local consent reads', () => {
  afterEach(() => jest.restoreAllMocks());

  it('propagates unavailable files without attempting backup or creating an empty file', () => {
    const readFile = jest.spyOn(fs, 'readFileSync').mockImplementation(() => {
      throw new Error('Fixture unavailable');
    });
    expect(() => read('newsletterSubscribers', { requireCurrent: true })).toThrow(
      'Fixture unavailable'
    );
    expect(
      readFile.mock.calls.filter(([file]) => String(file).includes('newsletterSubscribers.json'))
    ).toHaveLength(1);
  });

  it('propagates malformed or empty JSON instead of returning an eligible audience', () => {
    jest.spyOn(fs, 'readFileSync').mockReturnValue('');
    expect(() => read('users', { requireCurrent: true })).toThrow(SyntaxError);
  });

  it('accepts an explicitly saved empty collection', () => {
    jest.spyOn(fs, 'readFileSync').mockReturnValue('[]');
    expect(read('users', { requireCurrent: true })).toEqual([]);
  });
});
