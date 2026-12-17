'use strict';

jest.mock('../../utils/logger', () => ({ error: jest.fn() }));

describe('detached startup work shutdown', () => {
  let tracker;

  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
    tracker = require('../../utils/startupWork');
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('leaves timing unchanged and removes the completed work from the drain', async () => {
    const run = jest.fn();
    expect(tracker.enqueueStartupWork('normal', run)).toBe(true);
    expect(run).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    await tracker.stopStartupWork();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('cancels work not yet started, rejects late admission and shares the same drain', async () => {
    const run = jest.fn();
    expect(tracker.enqueueStartupWork('pending', run)).toBe(true);
    const drain = tracker.stopStartupWork();
    expect(tracker.stopStartupWork()).toBe(drain);
    expect(tracker.enqueueStartupWork('late', run)).toBe(false);
    await drain;
    await jest.advanceTimersByTimeAsync(0);
    expect(run).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('joins asynchronous work already started without allowing it to admit new work', async () => {
    let release = null;
    const run = jest.fn(
      () =>
        new Promise(resolve => {
          release = resolve;
        })
    );
    tracker.enqueueStartupWork('started', run);
    await jest.advanceTimersByTimeAsync(0);
    let drained = false;
    const stopping = tracker.stopStartupWork().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);
    expect(drained).toBe(false);
    expect(tracker.enqueueStartupWork('late', jest.fn())).toBe(false);
    release();
    await stopping;
    expect(drained).toBe(true);
  });

  test('logs failures and allows the other tasks to drain', async () => {
    const error = new TypeError('synthetic database failure');
    tracker.enqueueStartupWork('failure', () => {
      throw error;
    });
    const other = jest.fn();
    tracker.enqueueStartupWork('other', other);
    await jest.advanceTimersByTimeAsync(0);
    await tracker.stopStartupWork();
    expect(other).toHaveBeenCalledTimes(1);
    expect(require('../../utils/logger').error).toHaveBeenCalledWith(
      'Startup background work failed',
      { task: 'failure', type: 'TypeError' }
    );
  });
});
