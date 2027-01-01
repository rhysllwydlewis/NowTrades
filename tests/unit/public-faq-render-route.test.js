'use strict';

jest.mock('../../db-unified', () => ({ read: jest.fn() }));

const express = require('express');
const request = require('supertest');
const db = require('../../db-unified');
const { templateMiddleware, clearCache } = require('../../utils/template-renderer');

describe('Published FAQ request', () => {
  const app = express().use(templateMiddleware());

  beforeEach(() => {
    clearCache();
    db.read.mockReset();
  });

  test.each(['/faq', '/faq.html'])('uses confirmed content on %s', async path => {
    db.read.mockResolvedValue({
      faqs: [{ id: 'test', question: 'Which tools?', answer: 'Good tools.', order: 10 }],
    });
    const result = await request(app).get(path).expect(200);
    expect(db.read).toHaveBeenCalledWith('content', { requireCurrent: true, throwOnError: true });
    expect(result.text).toContain('<summary>Which tools?</summary>');
    expect(result.text).not.toContain('How do I find a tradesperson?');
    const schema = JSON.parse(
      result.text.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]
    );
    expect(schema.mainEntity).toEqual([
      {
        '@type': 'Question',
        name: 'Which tools?',
        acceptedAnswer: { '@type': 'Answer', text: 'Good tools.' },
      },
    ]);
  });

  test('the JSON-LD preserves Unicode line and paragraph separators safely', async () => {
    const answer = 'First\u2028Second\u2029Third';
    db.read.mockResolvedValue({
      faqs: [{ id: 'fixture', question: 'How?', answer, order: 1 }],
    });
    const result = await request(app).get('/faq').expect(200);
    const json = result.text.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1];
    expect(json).toContain('\\u2028');
    expect(json).toContain('\\u2029');
    expect(JSON.parse(json).mainEntity[0].acceptedAnswer.text).toBe(answer);
  });

  test('a read failure withholds stale FAQ and schema', async () => {
    db.read
      .mockResolvedValueOnce({
        faqs: [{ id: 'previous', question: 'Previously shown?', answer: 'Old answer.' }],
      })
      .mockRejectedValueOnce(new Error('Fixture read unavailable'));
    await request(app).get('/faq').expect(200);
    const result = await request(app).get('/faq').expect(503);
    expect(result.text).toContain('FAQs are currently unavailable');
    expect(result.text).not.toContain('Previously shown?');
    expect(result.text).not.toContain('How do I find a tradesperson?');
    expect(result.text).not.toContain('"FAQPage"');
    expect(result.headers['x-robots-tag']).toBe('noindex');
  });
});
