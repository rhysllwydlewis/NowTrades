'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Test adapter; it has no credentials, service endpoint, delete or public URL operation.
function createFixtureStore(root) {
  function file(key) {
    if (!/^homepage-media\/[\da-f-]{36}$/.test(key)) {
      throw new Error('Invalid fixture object key.');
    }
    return path.join(root, key.slice('homepage-media/'.length));
  }
  function version(stat) {
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`;
  }
  return {
    async putIfAbsent({ key, bytes }) {
      const target = file(key);
      const temporary = path.join(root, `.deposit-${randomUUID()}`);
      const handle = await fs.open(temporary, 'wx', 0o600);
      try {
        try {
          await handle.writeFile(bytes);
        } finally {
          await handle.close();
        }
        // Publish complete bytes atomically, with no replacement even across independent instances.
        await fs.link(temporary, target).catch(error => {
          if (error.code !== 'EEXIST') {
            throw error;
          }
        });
      } finally {
        await fs.unlink(temporary);
      }
    },
    async head({ key }) {
      const stat = await fs.stat(file(key), { bigint: true });
      return { size: Number(stat.size), revision: version(stat) };
    },
    async readRange({ key, revision, from, to }) {
      const handle = await fs.open(file(key), 'r');
      try {
        const stat = await handle.stat({ bigint: true });
        if (version(stat) !== revision) {
          throw new Error('Fixture object revision changed.');
        }
        const bytes = Buffer.alloc(to - from + 1);
        let n = 0;
        while (n < bytes.length) {
          const part = await handle.read(bytes, n, bytes.length - n, from + n);
          if (!part.bytesRead) {
            throw new Error('Incomplete fixture object.');
          }
          n += part.bytesRead;
        }
        return { revision, from, to, total: Number(stat.size), bytes };
      } finally {
        await handle.close();
      }
    },
  };
}

module.exports = { createFixtureStore };
