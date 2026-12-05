/**
 * Name matching for AA-PersonalityBench records.
 *
 * Kept free of UI imports so it can be unit-tested in Node. AA keys models by
 * slug (`gemini-4-argon`); our catalog ids look like `antigravity-cli/gemini-4.1-argon`
 * or `meta/muse-wonder-1.0`, so both sides are normalised to a comparable form.
 */

/**
 * Lower-case, punctuation-free form.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeName(value) {
    return String(value ?? '')
        .toLowerCase()
        .replace(/\([^)]*\)/g, ' ')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

/**
 * The model part of an entry id (`vendor/model` → `model`).
 * @param {unknown} model
 * @returns {string}
 */
function modelSegment(model) {
    const parts = String(model ?? '').split('/');
    return parts[parts.length - 1];
}

/**
 * Effort/mode suffixes AA appends when it scores one model at several
 * settings, strongest first: the first variant present stands for the model.
 */
const VARIANT_SUFFIXES = ['max', 'xhigh', 'high', 'adaptive', 'medium', 'low', 'non-reasoning'];

/**
 * Pick the personality key that matches a catalog model, or null.
 *
 * Candidates are checked in order: the model segment, then the display label.
 * A version suffix is tolerated (`muse-wonder-1-0` → `muse-wonder`) but only
 * when the remainder is purely numeric, so `grok-4-7` never matches `grok-4`.
 * AA scores some models on their preview (`mistral-large-4-preview`), which
 * then also covers the released model of the same name, and a catalog preview
 * (`ernie-5-5-flash-preview`) falls back to AA's released row. A model AA only
 * scored at named settings (`grok-4-6-xhigh`) takes its strongest variant.
 *
 * @param {{model?: string, modelLabel?: string}|null} entry
 * @param {Iterable<string>} keys Known record keys.
 * @returns {string|null}
 */
export function matchPersonalityKey(entry, keys) {
    if (!entry) {
        return null;
    }
    const known = keys instanceof Set ? keys : new Set(keys);
    const candidates = [
        normalizeName(modelSegment(entry.model)),
        normalizeName(entry.modelLabel),
    ].filter(Boolean);

    for (const candidate of candidates) {
        if (known.has(candidate)) {
            return candidate;
        }
    }
    for (const candidate of candidates) {
        for (const key of known) {
            if (!key) continue;
            const base = key.endsWith('-preview') ? key.slice(0, -'-preview'.length) : key;
            if (candidate === base) {
                return key;
            }
            if (candidate.startsWith(`${base}-`) && /^[0-9]+(-[0-9]+)*$/.test(candidate.slice(base.length + 1))) {
                return key;
            }
        }
    }
    for (const candidate of candidates) {
        const released = candidate.endsWith('-preview') ? candidate.slice(0, -'-preview'.length) : '';
        if (released && known.has(released)) {
            return released;
        }
        for (const suffix of VARIANT_SUFFIXES) {
            const variant = `${candidate}-${suffix}`;
            if (known.has(variant)) {
                return variant;
            }
        }
    }
    return null;
}
