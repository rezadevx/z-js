/**
 * Minimal internationalisation: nested message dictionaries, dot-path
 * keys, `{name}` interpolation, `one`/`other` plural forms, and a
 * fallback locale. Zero dependencies, no async loading.
 *
 * @example
 * const i18n = createI18n({
 *   locale: 'en',
 *   messages: {
 *     en: { greet: 'Hello {name}!', items: { one: '{count} item', other: '{count} items' } },
 *     id: { greet: 'Halo {name}!', items: '{count} item' },
 *   },
 * })
 * i18n.t('greet', { name: 'Reza' })        // 'Hello Reza!'
 * i18n.t('items', { count: 1 })            // '1 item'
 * i18n.t('items', { count: 5 })            // '5 items'
 */

/**
 * @typedef {object} I18nOptions
 * @property {Record<string, any>} messages   locale -> nested dictionary
 * @property {string} [locale]
 * @property {string} [fallbackLocale]
 */

function lookup(dict, key) {
  let node = dict;
  for (const part of String(key).split('.')) {
    if (node === null || typeof node !== 'object') return undefined;
    node = node[part];
  }
  return node;
}

function interpolate(template, params = {}) {
  return template.replace(/\{(\w+)\}/g, (whole, name) =>
    params[name] !== undefined ? String(params[name]) : whole);
}

/**
 * @param {I18nOptions} options
 */
export function createI18n(options = {}) {
  const messages = options.messages ?? {};
  let locale = options.locale ?? Object.keys(messages)[0] ?? 'en';
  const fallbackLocale = options.fallbackLocale ?? locale;

  function resolve(key) {
    const hit = lookup(messages[locale], key);
    if (hit !== undefined) return hit;
    return lookup(messages[fallbackLocale], key);
  }

  const i18n = {
    get locale() {
      return locale;
    },

    get fallbackLocale() {
      return fallbackLocale;
    },

    /** Switch the active locale. @param {string} next */
    setLocale(next) {
      locale = String(next);
      return i18n;
    },

    /** Locales that have dictionaries. */
    locales() {
      return Object.keys(messages);
    },

    /**
     * Merge more messages (deep, two levels: locale -> key -> value).
     * @param {string} loc
     * @param {Record<string, any>} dict
     */
    addMessages(loc, dict) {
      messages[loc] = { ...(messages[loc] ?? {}), ...dict };
      return i18n;
    },

    /** Whether `key` resolves in the active or fallback locale. */
    has(key) {
      return resolve(key) !== undefined;
    },

    /**
     * Translate `key`. Returns the key itself when missing.
     * Plural object values pick `one` when `params.count === 1` (or the
     * locale's own form when absent), else `other`.
     *
     * @param {string} key
     * @param {Record<string, any>} [params]
     * @returns {string}
     */
    t(key, params = {}) {
      const value = resolve(key);
      if (value === undefined) return String(key);
      let template;
      if (typeof value === 'string') {
        template = value;
      } else if (typeof value === 'object' && value !== null) {
        const form = params.count === 1 ? (value.one ?? value.other) : (value.other ?? value.one);
        if (typeof form !== 'string') return String(key);
        template = form;
      } else {
        return String(value);
      }
      return interpolate(template, params);
    },
  };

  return i18n;
}
