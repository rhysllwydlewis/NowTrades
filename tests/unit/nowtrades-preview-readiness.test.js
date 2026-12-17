const {
  previewReadiness,
  checkWithCleanup,
} = require('../../scripts/nowtrades-preview-readiness.cjs');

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

describe('preview checks preserve cleanup and original errors', () => {
  test('runs cleanup after a failed operation', async () => {
    const error = Error('read failed');
    const cleanup = jest.fn().mockResolvedValue(undefined);
    await expect(checkWithCleanup(jest.fn().mockRejectedValue(error), cleanup)).rejects.toBe(error);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  test('reports both errors when cleanup also fails', async () => {
    const errors = [Error('read failed'), Error('delete failed')];
    const result = checkWithCleanup(
      jest.fn().mockRejectedValue(errors[0]),
      jest.fn().mockRejectedValue(errors[1])
    );
    await expect(result).rejects.toMatchObject({
      errors,
      message: 'read failed; cleanup: delete failed',
    });
  });
});

describe('failed preview shutdown', () => {
  const { closeFailedPreview } = require('../../scripts/nowtrades-preview-readiness.cjs');

  test('stops accepting connections, drains them and then closes the database', async () => {
    const calls = [];
    let onClose;
    const gateway = {
      close: callback => {
        calls.push('listener');
        onClose = callback;
      },
      closeAllConnections: () => {
        calls.push('connections');
        onClose();
      },
    };
    await closeFailedPreview(gateway, async () => calls.push('database'));
    expect(calls).toEqual(['listener', 'connections', 'database']);
  });

  test('still closes the database if server shutdown reports a failure', async () => {
    const failure = Error('listener close failed');
    const gateway = { close: callback => callback(failure), closeAllConnections: jest.fn() };
    const closeDatabase = jest.fn().mockResolvedValue(undefined);
    await expect(closeFailedPreview(gateway, closeDatabase)).rejects.toBe(failure);
    expect(closeDatabase).toHaveBeenCalledTimes(1);
  });
});
