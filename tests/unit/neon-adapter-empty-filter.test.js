'use strict';

const { BSON, ObjectId } = require('mongodb');

const mockCollections = new Map();
const mockQuery = jest.fn(async (sql, args) => {
  if (sql === 'SELECT 1' || sql.includes('CREATE TABLE IF NOT EXISTS nowtrades_collections')) {
    return { rows: [] };
  }
  if (sql !== 'SELECT documents,indexes FROM nowtrades_collections WHERE name=$1') {
    throw new Error('Unexpected fixture database operation');
  }
  const fixture = mockCollections.get(args[0]);
  return { rows: fixture ? [JSON.parse(fixture)] : [] };
});

jest.mock('pg', () => ({
  Pool: jest.fn(() => ({
    on: jest.fn(),
    query: mockQuery,
    end: jest.fn(async () => undefined),
  })),
}));

jest.mock('../../scripts/neon-adapter/config', () => () => ({
  url: new URL('postgresql://fixture:fixture@127.0.0.1:55432/nowtrades_e2e'),
  localAcceptance: true,
  localPreview: false,
}));

const adapter = require('../../scripts/neon-adapter');
beforeAll(() => adapter.connect());
afterAll(() => adapter.close());

const id = new ObjectId('0123456789abcdef01234567');
const date = new Date('2035-03-15T12:00:00Z');
const first = {
  _id: id,
  score: 1,
  profile: { due: date, tags: ['oak', 'steel'] },
};
const second = { _id: 'second', score: 3, profile: { tags: [null, 3] } };
const third = { _id: 'third', score: 2, kind: 'temporary', expires: '2000-01-01' };

beforeEach(() => {
  const documents = [
    first,
    { _id: 'expired', expires: new Date(0), kind: 'temporary' },
    second,
    third,
  ];
  const indexes = [
    {
      key: { expires: 1 },
      expireAfterSeconds: 0,
      partialFilterExpression: { kind: 'temporary' },
    },
  ];
  mockCollections.set('fixtures', BSON.EJSON.stringify({ documents, indexes }));
  mockCollections.set('empty', BSON.EJSON.stringify({ documents: [], indexes: [] }));
  mockQuery.mockClear();
});

test('unfiltered reads preserve natural order, nested typed values and existing TTL behavior', async () => {
  const collection = await adapter.getCollection('fixtures');
  expect(await collection.find({}).toArray()).toEqual([first, second, third]);
  expect(await collection.find().toArray()).toEqual([first, second, third]);
  expect(await collection.find(Object.freeze({})).toArray()).toEqual([first, second, third]);
  expect(await collection.countDocuments({})).toBe(3);
  expect(await collection.estimatedDocumentCount()).toBe(3);
  expect(await collection.findOne({})).toEqual(first);
  expect(mockQuery).toHaveBeenCalledTimes(6);
  expect(mockQuery).toHaveBeenLastCalledWith(
    'SELECT documents,indexes FROM nowtrades_collections WHERE name=$1',
    ['fixtures']
  );
});

test('empty-predicate cursor options and result isolation are unchanged', async () => {
  const collection = await adapter.getCollection('fixtures');
  expect(
    await collection
      .find({})
      .sort({ score: -1 })
      .skip(1)
      .limit(1)
      .project({ _id: 1, score: 1 })
      .toArray()
  ).toEqual([{ _id: 'third', score: 2 }]);
  const cursor = collection.find({});
  expect(await cursor.hasNext()).toBe(true);
  const result = await cursor.next();
  result.profile.tags.push('changed locally');
  expect(await cursor.next()).toEqual(second);
  expect(await cursor.next()).toEqual(third);
  expect(await cursor.next()).toBeNull();
  expect(await collection.findOne({})).toEqual(first);
});

test('nonempty filters retain ID normalization, nested criteria and errors', async () => {
  const collection = await adapter.getCollection('fixtures');
  expect(await collection.findOne({ _id: id.toHexString() })).toEqual(first);
  expect(await collection.find({ 'profile.tags': 'steel' }).toArray()).toEqual([first]);
  expect(await collection.find({ score: { $gte: 2 } }).toArray()).toEqual([second, third]);
  await expect(collection.find({ $notAQueryOperator: true }).toArray()).rejects.toThrow();
  await expect(collection.find(null).toArray()).rejects.toThrow();
  await expect(collection.find([]).toArray()).rejects.toThrow();
});

test('missing and empty collections keep their original empty result', async () => {
  for (const name of ['missing', 'empty']) {
    const collection = await adapter.getCollection(name);
    expect(await collection.find({}).toArray()).toEqual([]);
    expect(await collection.findOne({})).toBeNull();
    expect(await collection.countDocuments()).toBe(0);
    expect(await collection.find({ $notAQueryOperator: true }).toArray()).toEqual([]);
  }
});
