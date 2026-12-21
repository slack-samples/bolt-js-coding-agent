import assert from 'node:assert';
import { describe, it } from 'node:test';

import { MAX_FILE_BYTES, readFiles, SharedMedia } from '../../agent/files.js';

describe('readFiles', () => {
  it('an image goes to the model as it is, with the token sent only to Slack', async (t) => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(Buffer.from(png, 'base64')));

    const shared = await readFiles('xoxb-example', [
      {
        id: 'F123',
        name: 'trace.png',
        mimetype: 'image/png',
        size: 69,
        url_private: 'https://files.slack.com/files-pri/T123-F123/trace.png',
      },
    ]);

    assert.deepStrictEqual(shared, {
      text: '',
      media: [new SharedMedia({ name: 'trace.png', mediaType: 'image/png', data: png })],
    });
    const [url, init] = /** @type {any} */ (fetch.mock.calls[0].arguments);
    assert.strictEqual(url.hostname, 'files.slack.com');
    assert.deepStrictEqual(init, { headers: { Authorization: 'Bearer xoxb-example' }, redirect: 'manual' });
  });

  it('a text file goes in the prompt', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response('FAIL tests/login.test.js\n'));

    const shared = await readFiles('xoxb-example', [
      {
        id: 'F123',
        name: 'build.log',
        mimetype: 'text/plain',
        size: 25,
        url_private: 'https://files.slack.com/files-pri/T123-F123/build.log',
      },
    ]);

    assert.deepStrictEqual(shared, { text: '<file name="build.log">\nFAIL tests/login.test.js\n\n</file>', media: [] });
  });

  it('a file hosted outside Slack is not downloaded', async (t) => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(''));

    const shared = await readFiles('xoxb-example', [
      {
        id: 'F123',
        name: 'design.pdf',
        mimetype: 'application/pdf',
        mode: 'external',
        is_external: true,
        url_private: 'https://example.com/design.pdf',
      },
    ]);

    assert.strictEqual(shared.text, "(design.pdf wasn't read: it's hosted outside Slack)");
    assert.strictEqual(fetch.mock.callCount(), 0);
  });

  it("a link to another host doesn't get the token", async (t) => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(''));

    const shared = await readFiles('xoxb-example', [
      {
        id: 'F123',
        name: 'trace.png',
        mimetype: 'image/png',
        url_private: 'https://files.slack.com.example.com/files-pri/T123-F123/trace.png',
      },
    ]);

    assert.strictEqual(shared.text, "(trace.png wasn't read: it isn't on Slack's file host)");
    assert.strictEqual(fetch.mock.callCount(), 0);
  });

  it('a file over the size limit is not downloaded', async (t) => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(''));

    const shared = await readFiles('xoxb-example', [
      {
        id: 'F123',
        name: 'recording.png',
        mimetype: 'image/png',
        size: MAX_FILE_BYTES + 1,
        url_private: 'https://files.slack.com/files-pri/T123-F123/recording.png',
      },
    ]);

    assert.strictEqual(shared.text, "(recording.png wasn't read: it's over 5 MB)");
    assert.strictEqual(fetch.mock.callCount(), 0);
  });

  it('a redirected download is not followed', async (t) => {
    t.mock.method(
      globalThis,
      'fetch',
      async () => new Response(null, { status: 302, headers: { location: 'https://files-origin.slack.com/' } }),
    );

    const shared = await readFiles('xoxb-example', [
      {
        id: 'F123',
        name: 'trace.png',
        mimetype: 'image/png',
        size: 69,
        url_private: 'https://files.slack.com/files-pri/T123-F123/trace.png',
      },
    ]);

    assert.strictEqual(
      shared.text,
      "(trace.png wasn't read: Slack redirected the download, which usually means the app needs reinstalling for the files:read scope)",
    );
  });

  it('a file that is not text is named as not read', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00])));

    const shared = await readFiles('xoxb-example', [
      {
        id: 'F123',
        name: 'build.zip',
        mimetype: 'application/zip',
        size: 6,
        url_private: 'https://files.slack.com/files-pri/T123-F123/build.zip',
      },
    ]);

    assert.deepStrictEqual(shared, {
      text: "(build.zip wasn't read: only PNG, JPEG, GIF, and WebP images, PDFs, and text files can be read)",
      media: [],
    });
  });
});
