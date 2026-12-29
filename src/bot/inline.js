/**
 * Inline query result builders.
 *
 * Each builder returns a plain object in mtcute's `InputInlineResult`
 * shape (the same objects mtcute's `BotInline.*` factories produce), so
 * results can be built without importing mtcute and passed straight to
 * `ctx.answerInline(results)` or `client.answerInline(query, results)`.
 *
 * @example
 * router.onInline(async (ctx) => {
 *   await ctx.answerInline([
 *     inlineArticle({ title: 'Docs', description: 'mtcute.dev', url: 'https://mtcute.dev' }),
 *     inlinePhoto({ media: 'https://example.com/cat.jpg', title: 'Cat' }),
 *   ])
 * })
 */

let autoSeq = 0;
function nextId() {
  return `z${++autoSeq}`;
}

function build(type, opts, required = []) {
  if (!opts || typeof opts !== 'object') {
    throw new TypeError(`inline ${type}: options object is required`);
  }
  for (const key of required) {
    if (opts[key] === undefined || opts[key] === null || opts[key] === '') {
      throw new TypeError(`inline ${type}: "${key}" is required`);
    }
  }
  const { id, type: _ignored, ...rest } = opts;
  return { type, id: id === undefined ? nextId() : String(id), ...rest };
}

/** Article result: title + optional description/url/thumb. `message` may override the sent text. */
export function inlineArticle(opts) {
  return build('article', opts, ['title']);
}

/** Photo result: `media` is a URL or file id; `title`/`description` optional. */
export function inlinePhoto(opts) {
  return build('photo', opts, ['media']);
}

/** GIF/animation result (silent mp4 or gif URL). */
export function inlineGif(opts) {
  return build('gif', opts, ['media']);
}

/** Video result: `media` URL/file id plus `title` (and optional mime/duration/thumb). */
export function inlineVideo(opts) {
  return build('video', opts, ['media']);
}

/** Audio result: `media` URL/file id; `title`/`performer` shown in clients. */
export function inlineAudio(opts) {
  return build('audio', opts, ['media']);
}

/** Voice message result. */
export function inlineVoice(opts) {
  return build('voice', opts, ['media']);
}

/** Generic file result (document). */
export function inlineFile(opts) {
  return build('file', opts, ['media']);
}

/** Sticker result from a file id/document reference. */
export function inlineSticker(opts) {
  return build('sticker', opts, ['media']);
}

/** Location result: `latitude`/`longitude` required, `title` optional. */
export function inlineGeo(opts) {
  return build('geo', opts, ['latitude', 'longitude']);
}

/** Venue result: coordinates + title/address. */
export function inlineVenue(opts) {
  return build('venue', opts, ['latitude', 'longitude', 'title']);
}

/** Contact result: `phoneNumber` required; `firstName` recommended. */
export function inlineContact(opts) {
  return build('contact', opts, ['phoneNumber']);
}

/** Game result by short name (must be the first result). */
export function inlineGame(opts) {
  return build('game', opts, ['shortName']);
}

/**
 * Escape hatch: build any result type verbatim.
 * @param {string} type
 * @param {object} opts
 */
export function inlineResult(type, opts) {
  return build(String(type), opts);
}

/** Namespace alias holding every builder, mirroring mtcute's `BotInline`. */
export const InlineResults = {
  article: inlineArticle,
  photo: inlinePhoto,
  gif: inlineGif,
  video: inlineVideo,
  audio: inlineAudio,
  voice: inlineVoice,
  file: inlineFile,
  sticker: inlineSticker,
  geo: inlineGeo,
  venue: inlineVenue,
  contact: inlineContact,
  game: inlineGame,
  result: inlineResult,
};
