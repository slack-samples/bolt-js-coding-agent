/**
 * Files shared with a message, downloaded from Slack so the agent can read them.
 *
 * Images and PDFs go to the model as they are, and text files go in the prompt.
 * Any other file is named in the prompt as not read, with the reason.
 */

import { clip } from './workspace.js';

/**
 * The fields of a Slack file object read here.
 * @typedef {Object} SlackFile
 * @property {string} [id]
 * @property {string | null} [name]
 * @property {string} [mimetype]
 * @property {number} [size]
 * @property {string} [url_private]
 * @property {string} [mode]
 * @property {boolean} [is_external]
 */

// Slack serves the files it hosts from here, and the bot token goes nowhere else.
const SLACK_FILE_HOST = 'files.slack.com';

// Well under the models' limits for one image or PDF, which count the base64 encoding.
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

// About 25,000 tokens of a text file. Clipping keeps most of the end, where a log's errors usually are.
export const MAX_TEXT_CHARS = 100_000;

const TOO_LARGE = `it's over ${MAX_FILE_BYTES / 1024 / 1024} MB`;

// Slack redirects a download it won't serve to the token, most often one without the `files:read` scope.
const REDIRECTED =
  'Slack redirected the download, which usually means the app needs reinstalling for the files:read scope';

/** @typedef {'application/pdf' | 'image/gif' | 'image/jpeg' | 'image/png' | 'image/webp'} MediaType */

/** @type {MediaType[]} */
const MEDIA_TYPES = ['application/pdf', 'image/gif', 'image/jpeg', 'image/png', 'image/webp'];

/** A reason a shared file wasn't read, told to the model. */
class Unreadable extends Error {}

/** An image or PDF shared with a message, for the model to read as it is. */
export class SharedMedia {
  /**
   * @param {Object} fields
   * @param {string} fields.name
   * @param {MediaType} fields.mediaType
   * @param {string} fields.data - The file's bytes, base64 encoded.
   */
  constructor({ name, mediaType, data }) {
    this.name = name;
    this.mediaType = mediaType;
    this.data = data;
  }
}

/**
 * Download a file Slack hosts, sending the bot token only to Slack's file host.
 *
 * A redirect isn't followed, since it could lead anywhere with the token.
 *
 * @param {string | undefined} token
 * @param {SlackFile} file
 * @returns {Promise<Buffer>}
 */
async function download(token, file) {
  if (file.mode === 'external' || file.is_external) throw new Unreadable("it's hosted outside Slack");
  if ((file.size ?? 0) > MAX_FILE_BYTES) throw new Unreadable(TOO_LARGE);
  if (!file.url_private) throw new Unreadable("Slack didn't include a link to download it");
  const url = new URL(file.url_private);
  const onSlack = url.protocol === 'https:' && url.hostname === SLACK_FILE_HOST;
  if (!onSlack) throw new Unreadable("it isn't on Slack's file host");
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, redirect: 'manual' });
  if (response.status >= 300 && response.status < 400) throw new Unreadable(REDIRECTED);
  if (response.status !== 200) throw new Unreadable(`downloading it returned HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_FILE_BYTES) throw new Unreadable(TOO_LARGE);
  return bytes;
}

/**
 * A file's bytes as text, or null for a file that isn't text.
 * @param {Buffer} bytes
 * @returns {string | null}
 */
function decoded(bytes) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text.includes('\0') ? null : text;
  } catch {
    return null;
  }
}

/**
 * Read the files shared with a message.
 *
 * Returns the text for the prompt, holding each text file and a note for each
 * file that wasn't read, and the images and PDFs to send with it.
 *
 * @param {string | undefined} token - The bot token, which needs the `files:read` scope.
 * @param {SlackFile[]} files
 * @returns {Promise<{ text: string, media: SharedMedia[] }>}
 */
export async function readFiles(token, files) {
  /** @type {string[]} */
  const parts = [];
  /** @type {SharedMedia[]} */
  const media = [];
  for (const file of files) {
    const name = file.name || file.id || 'a file';
    try {
      const bytes = await download(token, file);
      const mediaType = MEDIA_TYPES.find((type) => type === file.mimetype);
      if (mediaType) {
        media.push(new SharedMedia({ name, mediaType, data: bytes.toString('base64') }));
        continue;
      }
      const text = decoded(bytes);
      if (text === null) throw new Unreadable('only PNG, JPEG, GIF, and WebP images, PDFs, and text files can be read');
      parts.push(`<file name="${name}">\n${clip(text, MAX_TEXT_CHARS)}\n</file>`);
    } catch (e) {
      if (!(e instanceof Unreadable)) console.warn(`Couldn't read ${name}`, e);
      parts.push(`(${name} wasn't read: ${e instanceof Unreadable ? e.message : "it couldn't be downloaded"})`);
    }
  }
  return { text: parts.join('\n\n'), media };
}
