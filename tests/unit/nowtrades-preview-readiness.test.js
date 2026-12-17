const { previewReadiness } = require('../../scripts/nowtrades-preview-readiness.cjs');

describe('NowTrades preview revision evidence', () => {
  test('reports the exact running commit without changing readiness', () => {
    const revision = 'abcdef1234'.repeat(4);
    expect(previewReadiness(true, revision)).toEqual({
      status: 'ok',
      mode: 'public-isolated-demo',
      database: 'postgresql',
      externalDatabase: true,
      revision,
    });
    expect(previewReadiness(false, revision).status).toBe('initializing');
  });

  test.each([undefined, '', 'abcdef1', 'unexpected-value'])(
    'omits non-commit deployment metadata (%s)',
    value => expect(previewReadiness(true, value)).not.toHaveProperty('revision')
  );
});
