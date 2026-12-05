/**
 * Client identities the gateway presents to services that gate on them. One
 * pin per client, tracking upstream OMP (`providers/claude-code-fingerprint.ts`,
 * `registry/oauth/kimi.ts`).
 *
 * A stale pin fails visibly: Anthropic rejects a Claude Code version older than
 * the model requires ("version X or newer is required"). Bump these with the
 * catalog.
 *
 * Each value can be overridden with the same `PI_AI_*` variable OMP reads.
 */

/** Latest `@anthropic-ai/claude-code` release on npm. */
export const CLAUDE_CODE_VERSION = '2.1.322';
/** `@anthropic-ai/sdk` version bundled by that Claude Code release. */
export const CLAUDE_CODE_SDK_VERSION = '0.128.0';
export const KIMI_CLI_VERSION = '18.18.6';

/**
 * @param {Record<string, string|undefined>|undefined} env
 * @param {string} name
 */
function envValue(env, name) {
    const value = env?.[name];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** @param {Record<string, string|undefined>} [env] */
export function claudeCodeVersion(env = process.env) {
    return envValue(env, 'PI_AI_CLAUDE_CODE_VERSION') || CLAUDE_CODE_VERSION;
}

/** User-Agent of Claude Code's CLI inference entrypoint. */
export function claudeCliUserAgent(env = process.env) {
    return `claude-cli/${claudeCodeVersion(env)} (external, cli)`;
}
