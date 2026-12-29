'use strict';

describe('action prompt scheduling shutdown', () => {
  const previousEnv = process.env;
  let scheduler;
  let read;
  let scheduleJob;
  let cancel;
  let withLock;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetModules();
    process.env = { ...previousEnv, ACTION_PROMPTS_ENABLED: 'true', ACTION_PROMPTS_CRON: '' };
    read = jest.fn();
    cancel = jest.fn();
    withLock = jest.fn().mockResolvedValue();
    scheduleJob = jest.fn(() => ({ cancel, nextInvocation: () => null }));
    jest.doMock('../../db-unified', () => ({ read }));
    jest.doMock('../../utils/logger', () => ({
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    }));
    jest.doMock('node-schedule', () => ({ scheduleJob }));
    jest.doMock('../../services/schedulerLock.service', () => ({ withLock }));
    scheduler = require('../../services/actionPromptScheduler');
  });

  afterEach(() => {
    jest.useRealTimers();
    process.env = previousEnv;
  });

  test('stops the timer and pending startup work, leaving the cron registered for global drain', async () => {
    const baselineTimers = jest.getTimerCount();
    scheduler.scheduleActionPrompts();
    scheduler.scheduleActionPrompts();
    expect(scheduleJob).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(baselineTimers + 2);
    await scheduler.stopActionPromptScheduling();
    expect(jest.getTimerCount()).toBe(baselineTimers);
    expect(cancel).not.toHaveBeenCalled();
    await scheduler.notifyCronChanged();
    await jest.advanceTimersByTimeAsync(300000);
    expect(withLock).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(scheduler.scheduleActionPrompts().scheduled).toBe(false);
  });

  test('drains an in-flight settings poll without re-registering a job on completion', async () => {
    let releaseRead;
    read.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          releaseRead = resolve;
        })
    );
    scheduler.scheduleActionPrompts();
    await jest.advanceTimersByTimeAsync(300000);
    expect(read).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(300000);
    expect(read).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stopping = scheduler.stopActionPromptScheduling().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    releaseRead({ emailAutomation: { actionPrompts: { cron: '12 1 * * *' } } });
    await stopping;
    expect(scheduleJob).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('rejects an invalid environment schedule before calling the parser', () => {
    process.env.ACTION_PROMPTS_CRON = `0 9 * * ${'x'.repeat(257)}`;
    expect(scheduler.scheduleActionPrompts()).toEqual({
      scheduled: false,
      cronExpr: null,
      nextRun: null,
    });
    expect(scheduleJob).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  test('invalid persisted or parser-rejected replacement cannot cancel the working job', async () => {
    expect(scheduler.scheduleActionPrompts().scheduled).toBe(true);
    expect(scheduleJob).toHaveBeenCalledTimes(1);
    const badCron = `0 9 * * ${'x'.repeat(257)}`;
    read.mockResolvedValue({ emailAutomation: { actionPrompts: { cron: badCron } } });
    await scheduler.notifyCronChanged();
    await jest.advanceTimersByTimeAsync(300000);
    expect(scheduleJob).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    const rejectedCron = '0 99 * * *';
    read.mockResolvedValue({ emailAutomation: { actionPrompts: { cron: rejectedCron } } });
    scheduleJob.mockReturnValueOnce(null);
    await scheduler.notifyCronChanged();
    expect(scheduleJob).toHaveBeenCalledTimes(2);
    expect(cancel).not.toHaveBeenCalled();
    scheduleJob.mockImplementationOnce(() => {
      throw Error('invalid fixture schedule');
    });
    await scheduler.notifyCronChanged();
    expect(cancel).not.toHaveBeenCalled();
    read.mockResolvedValue({ emailAutomation: { actionPrompts: { cron: '30 8 * * MON-FRI' } } });
    await scheduler.notifyCronChanged();
    expect(scheduleJob).toHaveBeenCalledTimes(4);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(scheduler.scheduleActionPrompts().cronExpr).toBe('30 8 * * MON-FRI');
    const logger = require('../../utils/logger');
    expect(JSON.stringify([...logger.info.mock.calls, ...logger.warn.mock.calls])).not.toContain(
      badCron
    );
    await scheduler.stopActionPromptScheduling();
  });
});
