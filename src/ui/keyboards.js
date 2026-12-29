/**
 * Inline keyboard builder producing plain, mtcute-agnostic rows:
 * `[{ text, data } | { text, url }, …]` per row.
 * The z-js Client converts these to mtcute markup at send time, so this
 * module stays dependency-free and unit-testable.
 */

const encoder = new TextEncoder();

/** @typedef {{ text: string, data?: string, url?: string }} ButtonLike */

function normalizeButton(button) {
  if (!button || typeof button !== 'object') throw new TypeError('button must be an object');
  const text = String(button.text ?? '');
  if (!text) throw new TypeError('button text is required');
  if (button.url !== undefined) return { text, url: String(button.url) };
  const data = String(button.data ?? '');
  if (encoder.encode(data).length > 64) {
    throw new RangeError(`callback data exceeds 64 bytes: ${data.slice(0, 32)}…`);
  }
  return { text, data };
}

export class Keyboard {
  /**
   * @param {ButtonLike[][]} [rows] pre-built rows (copied)
   */
  constructor(rows) {
    /** @type {ButtonLike[][]} */
    this._rows = (rows ?? []).map((row) => row.map(normalizeButton));
  }

  /** Append a callback button to the current (last) row. */
  button(text, data) {
    this._current().push(normalizeButton({ text, data }));
    return this;
  }

  /** Append a URL button to the current row. */
  url(text, url) {
    this._current().push(normalizeButton({ text, url }));
    return this;
  }

  /** Append a whole row of `{ text, data }` / `{ text, url }` buttons. */
  row(...buttons) {
    const normalized = buttons.flat().map(normalizeButton);
    const last = this._rows[this._rows.length - 1];
    if (last && last.length === 0) this._rows[this._rows.length - 1] = normalized;
    else this._rows.push(normalized);
    return this;
  }

  /** Start a new row for subsequent button()/url() calls. */
  newRow() {
    const last = this._rows[this._rows.length - 1];
    if (!last || last.length > 0) this._rows.push([]);
    return this;
  }

  _current() {
    if (!this._rows.length || this._rows[this._rows.length - 1].length === 0) {
      if (!this._rows.length) this._rows.push([]);
    }
    return this._rows[this._rows.length - 1];
  }

  /** Deep-copied plain rows, ready for `client.send(chatId, text, { keyboard })`. */
  build() {
    return this._rows.map((row) => row.map((b) => ({ ...b })));
  }

  toJSON() {
    return this.build();
  }

  get size() {
    return this._rows.reduce((n, row) => n + row.length, 0);
  }

  /** Build rows directly from a nested array (validated + copied). */
  static inline(rows) {
    return new Keyboard(rows).build();
  }
}

/** Alias — keyboards in z-js are inline keyboards. */
export const InlineKeyboard = Keyboard;

/** Convenience: `inlineKeyboard([[{ text: 'A', data: 'a' }]])` → validated rows. */
export function inlineKeyboard(rows) {
  return Keyboard.inline(rows);
}
