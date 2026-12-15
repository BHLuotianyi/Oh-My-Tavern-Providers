import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// agy-cli writes its agent definition under the home folder; keep it in a sandbox.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'omtp-cli-'));
process.env.HOME = sandbox;
process.env.USERPROFILE = sandbox;

const { applyCliRoute, clearCliLookupCache, supportsLegacyOAuth } = await import('../../server-plugin/lib/cli-routes.mjs');
const { KeyStore } = await import('../../server-plugin/lib/key-store.mjs');
const { resolveProviderCredentials } = await import('../../server-plugin/lib/gateway-server.mjs');
const claude = await import('../../server-plugin/lib/adapters/claude-cli.mjs');
const agy = await import('../../server-plugin/lib/adapters/agy-cli.mjs');
const { renderPrompt } = await import('../../server-plugin/lib/adapters/cli-common.mjs');

/**
 * A fake CLI: records argv, stdin and the system prompt it was given, then
 * replays `STUB_LINES` on stdout, `STUB_STDERR` on stderr and exits `STUB_EXIT`.
 */
const STUB = `#!/usr/bin/env node
const fs = require('node:fs');
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { stdin += c; });
process.stdin.on('end', () => {
    const argv = process.argv.slice(2);
    const fileArg = argv.indexOf('--system-prompt-file');
    const systemFile = fileArg >= 0 ? argv[fileArg + 1] : process.env.GEMINI_SYSTEM_MD;
    fs.writeFileSync(process.env.STUB_RECORD, JSON.stringify({
        argv,
        stdin,
        cwd: process.cwd(),
        system: systemFile ? fs.readFileSync(systemFile, 'utf8') : null,
    }));
    for (const line of JSON.parse(process.env.STUB_LINES || '[]')) process.stdout.write(JSON.stringify(line) + '\\n');
    if (process.env.STUB_STDERR) process.stderr.write(process.env.STUB_STDERR);
    process.exitCode = Number(process.env.STUB_EXIT || 0);
});
`;
const stubPath = path.join(sandbox, 'fake-cli');
fs.writeFileSync(stubPath, STUB, { mode: 0o755 });
const recordPath = path.join(sandbox, 'record.json');

function useStub({ lines = [], stderr = '', exit = 0 } = {}) {
    process.env.STUB_RECORD = recordPath;
    process.env.STUB_LINES = JSON.stringify(lines);
    process.env.STUB_STDERR = stderr;
    process.env.STUB_EXIT = String(exit);
    fs.rmSync(recordPath, { force: true });
}

const record = () => JSON.parse(fs.readFileSync(recordPath, 'utf8'));

function ctxFor(command, model, extra = {}) {
    return {
        provider: 'test',
        model,
        signal: null,
        catalogProvider: { models: [{ id: model, name: model }] },
        cli: { command, label: command, path: stubPath, workDir: path.join(sandbox, 'work', command) },
        ...extra,
    };
}

const CHAT = [
    { role: 'system', content: 'You are Captain Redbeard.' },
    { role: 'user', content: 'Ahoy' },
    { role: 'assistant', content: 'Arr!' },
    { role: 'user', content: 'Where to?' },
];

const skipOnWindows = { skip: process.platform === 'win32' ? 'stub CLI is a shebang script' : false };

test('Antigravity runs only through agy; the legacy switch cannot bring direct OAuth back', () => {
    clearCliLookupCache();
    const env = { OMTP_AGY_PATH: stubPath };
    const stored = { id: 'antigravity-cli', adapter: 'openai', apiKey: '{"access":"tok","refresh":"r"}', keySource: 'omtp', available: true };

    const routed = applyCliRoute(stored, sandbox, env);
    assert.equal(routed.adapter, 'agy-cli');
    assert.equal(routed.apiKey, '', 'the OAuth token never reaches the CLI route');
    assert.equal(routed.available, true);
    assert.equal(routed.cli.legacyCredential, true);
    assert.equal(routed.cli.workDir, path.join(sandbox, 'cli', 'agy'));

    const legacy = applyCliRoute({ ...stored, legacyOAuth: true }, sandbox, env);
    assert.equal(legacy.adapter, 'agy-cli');
    assert.equal(legacy.apiKey, '');
    assert.equal(supportsLegacyOAuth('antigravity-cli'), false);
    assert.equal(supportsLegacyOAuth('anthropic'), true);
});

test('a plain Anthropic API key keeps the direct API; subscription tokens do not', () => {
    clearCliLookupCache();
    const env = { OMTP_CLAUDE_PATH: stubPath };
    const apiKey = applyCliRoute({ id: 'anthropic', adapter: 'anthropic', apiKey: 'sk-ant-api03-x', keySource: 'st' }, sandbox, env);
    assert.equal(apiKey.adapter, 'anthropic');
    const oat = applyCliRoute({ id: 'anthropic', adapter: 'anthropic', apiKey: 'sk-ant-oat01-x', keySource: 'env' }, sandbox, env);
    assert.equal(oat.adapter, 'claude-cli');
    assert.equal(oat.cli.legacyCredential, false, 'an env token is not a stored sign-in');
    const none = applyCliRoute({ id: 'anthropic', adapter: 'anthropic', apiKey: '', keySource: 'none' }, sandbox, env);
    assert.equal(none.adapter, 'claude-cli');
});

test('a missing CLI leaves the provider unavailable and points at the install guide', () => {
    clearCliLookupCache();
    const routed = applyCliRoute(
        { id: 'antigravity-cli', adapter: 'openai', apiKey: '', keySource: 'none', available: false },
        sandbox,
        { OMTP_AGY_PATH: path.join(sandbox, 'missing-agy'), PATH: '' },
    );
    assert.equal(routed.adapter, 'agy-cli');
    assert.equal(routed.available, false);
    assert.equal(routed.keySource, 'none');
    assert.equal(routed.cli.path, '');
    assert.equal(routed.cli.installUrl, 'https://antigravity.google/docs/install?tab=cli');
});

test('on Windows agy is found in its install folder even when PATH predates the install', (t) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    t.after(() => {
        Object.defineProperty(process, 'platform', platform);
        clearCliLookupCache();
    });
    const localAppData = path.join(sandbox, 'LocalAppData');
    const agyExe = path.join(localAppData, 'agy', 'bin', 'agy.EXE');
    fs.mkdirSync(path.dirname(agyExe), { recursive: true });
    fs.writeFileSync(agyExe, '');
    clearCliLookupCache();
    const routed = applyCliRoute(
        { id: 'antigravity-cli', adapter: 'openai', apiKey: '', keySource: 'none', available: false },
        sandbox,
        { Path: path.join(sandbox, 'elsewhere'), PATHEXT: '.COM;.EXE', LOCALAPPDATA: localAppData },
    );
    assert.equal(routed.cli.path, agyExe);
    assert.equal(routed.available, true);
});

test('agy-cli names the install guide when agy is missing', async () => {
    const response = await agy.chat(
        { messages: CHAT },
        { model: 'gemini-4-carbon', cli: { command: 'agy', path: '', installUrl: 'https://antigravity.google/docs/install?tab=cli' } },
    );
    assert.equal(response.status, 503);
    assert.match((await response.json()).error.message, /install it from https:\/\/antigravity\.google\/docs\/install/);
});

test('the stored legacyOAuth switch decides the Anthropic route end to end', async () => {
    clearCliLookupCache();
    const root = fs.mkdtempSync(path.join(sandbox, 'store-'));
    const store = new KeyStore({ root, resolveStSecret: () => '', env: { OMTP_CLAUDE_PATH: stubPath } });
    const provider = { id: 'anthropic', label: 'Anthropic', gatewayAdapter: 'anthropic', baseUrl: 'https://api.anthropic.com', authKind: 'oauth', models: [] };
    await store.setProviderConfig('anthropic', { apiKey: '{"access":"tok"}' });

    let resolved = await resolveProviderCredentials(store, provider);
    assert.equal(resolved.adapter, 'claude-cli');
    assert.equal(resolved.legacyOAuth, false);

    await store.setProviderConfig('anthropic', { legacyOAuth: true });
    resolved = await resolveProviderCredentials(store, provider);
    assert.equal(resolved.adapter, 'anthropic');
    assert.equal(resolved.apiKey, '{"access":"tok"}');

    await store.setProviderConfig('anthropic', { legacyOAuth: false });
    assert.equal((await store.getProviderConfig('anthropic')).legacyOAuth, undefined);
});

test('the prompt keeps system text apart and asks to continue an unfinished assistant turn', () => {
    const prompt = renderPrompt([...CHAT, { role: 'assistant', content: 'We sail' }]);
    assert.equal(prompt.system, 'You are Captain Redbeard.');
    const text = prompt.blocks.map((block) => block.text).join('');
    assert.match(text, /<user>\nAhoy\n<\/user>\n\n<assistant>\nArr!\n<\/assistant>/);
    assert.match(text, /continue it from exactly where it stops/);
    assert.equal(renderPrompt([{ role: 'system', content: 'only system' }]), null);
});

test('claude-cli streams deltas into an OpenAI completion with usage', skipOnWindows, async () => {
    useStub({
        lines: [
            { type: 'system', subtype: 'init' },
            { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hmm' } } },
            { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } } },
            { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'lo' } } },
            { type: 'assistant', message: { content: [{ type: 'text', text: 'Hello' }] } },
            { type: 'result', subtype: 'success', is_error: false, result: 'Hello', stop_reason: 'end_turn', usage: { input_tokens: 10, cache_read_input_tokens: 5, cache_creation_input_tokens: 2, output_tokens: 7 } },
        ],
    });
    const response = await claude.chat({ messages: CHAT, reasoning_effort: 'high', temperature: 0.3 }, ctxFor('claude', 'claude-sonnet-5-5'));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.choices[0].message.content, 'Hello', 'deltas are not doubled by the final assistant message');
    assert.equal(body.choices[0].message.reasoning_content, 'hmm');
    assert.deepEqual(
        { prompt: body.usage.prompt_tokens, completion: body.usage.completion_tokens, cached: body.usage.prompt_tokens_details.cached_tokens },
        { prompt: 17, completion: 7, cached: 5 },
    );

    const seen = record();
    assert.equal(seen.system, 'You are Captain Redbeard.');
    const tools = seen.argv.indexOf('--tools');
    assert.equal(seen.argv[tools + 1], '', 'all tools disabled');
    assert.ok(seen.argv.includes('--safe-mode'));
    assert.deepEqual(seen.argv.slice(seen.argv.indexOf('--effort'), seen.argv.indexOf('--effort') + 2), ['--effort', 'high']);
    const input = JSON.parse(seen.stdin);
    assert.equal(input.type, 'user');
    assert.match(input.message.content[0].text, /<user>\nWhere to\?\n<\/user>/);
    assert.equal(fs.readdirSync(path.join(sandbox, 'work', 'claude', '.omtp-requests')).length, 0, 'system prompt file removed');
});

test('claude-cli reports a signed-out CLI as a 401 before any text', skipOnWindows, async () => {
    useStub({
        lines: [
            { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } },
            { type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' },
        ],
        exit: 1,
    });
    const response = await claude.chat({ messages: CHAT, stream: true }, ctxFor('claude', 'claude-sonnet-5-5'));
    assert.equal(response.status, 401);
    assert.match((await response.json()).error.message, /Not logged in/);
});

/**
 * A fake `agy acp`: logs every JSON-RPC message it receives to `ACP_RECORD`,
 * offers two models and four thinking levels, asks for a permission before
 * each reply, and answers `Reply <session>.` (or waits for a cancel when the
 * prompt starts with SLOW, or fails sign-in when `ACP_AUTH=1`).
 */
const ACP_STUB = `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const log = (message) => fs.appendFileSync(process.env.ACP_RECORD, JSON.stringify(message) + '\\n');
log({ argv: process.argv.slice(2), cwd: process.cwd() });
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
const MODELS = ['gemini-4-carbon', 'claude-opus-5-5'];
const LEVELS = ['low', 'medium', 'high', 'xhigh'];
let sessions = 0;
let nextId = 1000;
const waiting = new Map();
const cancels = new Map();
readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const message = JSON.parse(line);
    log(message);
    if (!message.method) {
        const resume = waiting.get(message.id);
        waiting.delete(message.id);
        resume?.();
        return;
    }
    const reply = (result) => send({ jsonrpc: '2.0', id: message.id, result });
    const fail = (code, text) => send({ jsonrpc: '2.0', id: message.id, error: { code, message: text } });
    const params = message.params || {};
    switch (message.method) {
        case 'initialize':
            return reply({ protocolVersion: 1, agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } } });
        case 'session/new':
            return reply({
                sessionId: 's' + (++sessions),
                configOptions: [
                    { id: 'model', category: 'model', currentValue: 'gemini-4-carbon', options: MODELS.map((value) => ({ value })) },
                    { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: LEVELS.map((value) => ({ value })) },
                ],
            });
        case 'session/set_config_option':
            return [...MODELS, ...LEVELS].includes(params.value) ? reply({}) : fail(-32602, 'Unknown model ID: ' + params.value);
        case 'session/close':
            return reply({});
        case 'session/cancel':
            return cancels.get(params.sessionId)?.();
        case 'session/prompt': {
            if (process.env.ACP_AUTH === '1') return fail(-32000, 'Authentication required');
            const sessionId = params.sessionId;
            const text = params.prompt.filter((block) => block.type === 'text').map((block) => block.text).join('');
            const update = (body) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: body } });
            if (text.startsWith('SLOW')) {
                cancels.set(sessionId, () => reply({ stopReason: 'cancelled' }));
                return;
            }
            const permission = nextId++;
            waiting.set(permission, () => {
                update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } });
                update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reply ' + sessionId } });
                update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '.' } });
                reply({ stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 4, cachedReadTokens: 20, cachedWriteTokens: 0, thoughtTokens: 1, totalTokens: 34 } });
            });
            return send({ jsonrpc: '2.0', id: permission, method: 'session/request_permission', params: { sessionId, options: [] } });
        }
    }
});
`;
const acpStubPath = path.join(sandbox, 'fake-agy');
fs.writeFileSync(acpStubPath, ACP_STUB, { mode: 0o755 });
test.after(() => agy.closeAgents());

/**
 * A ctx for one fake agy process (a separate work folder means a separate
 * process) and a reader for the messages it received.
 * @param {string} name
 * @param {string} model
 */
function agyStub(name, model) {
    const recordFile = path.join(sandbox, `acp-${name}.jsonl`);
    fs.rmSync(recordFile, { force: true });
    process.env.ACP_RECORD = recordFile;
    const ctx = ctxFor('agy', model, {
        cli: { command: 'agy', label: 'agy', path: acpStubPath, workDir: path.join(sandbox, 'work', `agy-${name}`) },
    });
    const received = () => (fs.existsSync(recordFile) ? fs.readFileSync(recordFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
    const calls = (method) => received().filter((message) => message.method === method);
    return { ctx, received, calls };
}

/** @param {Response} response */
async function sseText(response) {
    const frames = (await response.text()).split('\n\n').filter(Boolean).map((frame) => frame.replace(/^data: /, ''));
    assert.equal(frames.at(-1), '[DONE]');
    const chunks = frames.slice(0, -1).map((frame) => JSON.parse(frame));
    return {
        content: chunks.map((chunk) => chunk.choices[0]?.delta?.content || '').join(''),
        reasoning: chunks.map((chunk) => chunk.choices[0]?.delta?.reasoning_content || '').join(''),
        usage: chunks.at(-1).usage,
    };
}

test('agy keeps an ACP session per chat, sends only the new user turn, and starts over on a regenerate', skipOnWindows, async () => {
    const { ctx, received, calls } = agyStub('reuse', 'gemini-4-carbon');
    const system = { role: 'system', content: 'You are Captain Redbeard.' };

    const first = await sseText(await agy.chat({ messages: [system, { role: 'user', content: 'Ahoy' }], stream: true }, ctx));
    assert.equal(first.content, 'Reply s1.');
    assert.equal(first.reasoning, 'hmm');
    assert.deepEqual(
        { prompt: first.usage.prompt_tokens, completion: first.usage.completion_tokens, cached: first.usage.prompt_tokens_details.cached_tokens },
        { prompt: 30, completion: 4, cached: 20 },
    );

    const continued = [system, { role: 'user', content: 'Ahoy' }, { role: 'assistant', content: 'Reply s1.' }, { role: 'user', content: 'Where to?' }];
    const second = await (await agy.chat({ messages: continued }, ctx)).json();
    assert.equal(second.choices[0].message.content, 'Reply s1.', 'the same session answers');

    // A regenerate resends the chat without the reply agy already holds.
    const third = await (await agy.chat({ messages: continued }, ctx)).json();
    assert.equal(third.choices[0].message.content, 'Reply s2.');

    assert.deepEqual(received()[0].argv, ['acp', '--agent', agy.AGENT_NAME]);
    assert.equal(calls('initialize').length, 1, 'one agy process serves every turn');
    assert.equal(calls('initialize')[0].params.clientInfo.name, 'omtp-model-hub');
    const opened = calls('session/new');
    assert.equal(opened.length, 2);
    assert.equal(opened[0].params._meta.antigravity.systemPrompt.append, 'You are Captain Redbeard.');
    const prompts = calls('session/prompt').map((message) => message.params.prompt.map((block) => block.text).join(''));
    assert.equal(prompts[0], 'Ahoy');
    assert.equal(prompts[1], 'Where to?');
    assert.match(prompts[2], /<user>\nAhoy\n<\/user>\n\n<assistant>\nReply s1\.\n<\/assistant>\n\n<user>\nWhere to\?\n<\/user>/);
    const permissions = received().filter((message) => !message.method && message.id >= 1000);
    assert.equal(permissions.length, 3);
    assert.ok(permissions.every((message) => message.result.outcome.outcome === 'cancelled'), 'every permission is refused');
    const agentFile = path.join(sandbox, '.gemini', 'config', 'agents', `${agy.AGENT_NAME}.md`);
    assert.match(fs.readFileSync(agentFile, 'utf8'), /tools: \[\]\n[\s\S]*excludeDefaultComponents: true/);
});

test('agy picks the model and thinking level on the session and names the models it offers', skipOnWindows, async () => {
    const { ctx, calls } = agyStub('config', 'gemini-4-carbon-low');
    const ahoy = [{ role: 'user', content: 'Ahoy' }];
    assert.equal((await agy.chat({ messages: ahoy }, ctx)).status, 200);
    const maxed = await agy.chat({ messages: [{ role: 'user', content: 'Again' }], reasoning_effort: 'max' }, { ...ctx, model: 'claude-opus-5-5' });
    assert.equal(maxed.status, 200);
    assert.deepEqual(
        calls('session/set_config_option').map((message) => [message.params.sessionId, message.params.configId, message.params.value]),
        [['s1', 'thought_level', 'low'], ['s2', 'model', 'claude-opus-5-5'], ['s2', 'thought_level', 'xhigh']],
    );

    const unknown = await agy.chat({ messages: ahoy }, { ...ctx, model: 'gemini-4-argon' });
    assert.equal(unknown.status, 400);
    assert.match((await unknown.json()).error.message, /gemini-4-argon; this account offers gemini-4-carbon, claude-opus-5-5/);
});

test('agy reports a signed-out CLI as a 401', skipOnWindows, async () => {
    const { ctx } = agyStub('auth', 'gemini-4-carbon');
    process.env.ACP_AUTH = '1';
    try {
        const response = await agy.chat({ messages: CHAT, stream: true }, ctx);
        assert.equal(response.status, 401);
        assert.match((await response.json()).error.message, /not signed in: run `agy`/);
    } finally {
        delete process.env.ACP_AUTH;
    }
});

test('agy forwards inline images and refuses linked ones', skipOnWindows, async () => {
    const { ctx, calls } = agyStub('images', 'gemini-4-carbon');
    const inline = await agy.chat({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }],
    }, ctx);
    assert.equal(inline.status, 200);
    assert.deepEqual(calls('session/prompt')[0].params.prompt, [{ type: 'text', text: 'look' }, { type: 'image', mimeType: 'image/png', data: 'AAAA' }]);

    const linked = await agy.chat({
        messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] }],
    }, ctx);
    assert.equal(linked.status, 400);
});

test('aborting an agy turn cancels it and the chat starts a fresh session', skipOnWindows, async () => {
    const { ctx, calls } = agyStub('abort', 'gemini-4-carbon');
    const controller = new AbortController();
    const pending = agy.chat({ messages: [{ role: 'user', content: 'SLOW tale' }] }, { ...ctx, signal: controller.signal });
    while (calls('session/prompt').length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    assert.equal((await pending).status, 499);
    assert.equal(calls('session/cancel').length, 1);

    const retry = [{ role: 'user', content: 'SLOW tale' }, { role: 'assistant', content: 'Once' }, { role: 'user', content: 'Hello?' }];
    assert.equal((await agy.chat({ messages: retry }, ctx)).status, 200);
    assert.equal(calls('session/new').length, 2, 'a cancelled session is never reused');
});

test('claude-cli listModels reads the signed-out status even though the CLI exits 1', skipOnWindows, async () => {
    useStub({ lines: [{ loggedIn: false, authMethod: 'none' }], exit: 1 });
    await assert.rejects(claude.listModels(ctxFor('claude', 'claude-sonnet-5-5')), /not signed in \(HTTP 401\)/);
    useStub({ lines: [{ loggedIn: true, authMethod: 'claude.ai' }] });
    assert.deepEqual(await claude.listModels(ctxFor('claude', 'claude-sonnet-5-5')), [{ id: 'claude-sonnet-5-5', name: 'claude-sonnet-5-5' }]);
    assert.deepEqual(record().argv, ['auth', 'status', '--json']);
});

test('agy-cli collapses the per-level model ids into one model per family', () => {
    assert.deepEqual(
        agy.parseModelList([
            'Fetching available models...',
            'gemini-4-neon-high\tGemini 4 Neon (High)',
            'gemini-4-neon-low\tGemini 4 Neon (Low)',
            'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
            'claude-opus-5-5-xhigh\tClaude Opus 5.5 (XHigh)',
        ].join('\n')),
        [
            { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'high'] },
            { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
            { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: ['xhigh'] },
        ],
    );
    assert.equal(agy.pickEffort('max', ['low', 'medium', 'high', 'xhigh']), 'xhigh');
    assert.equal(agy.pickEffort('minimal', ['low', 'high']), 'low');
    assert.equal(agy.pickEffort('medium', ['low', 'high']), 'low');
});

test('CLI adapters refuse model ids that are not plain slugs', async () => {
    const response = await claude.chat({ messages: CHAT }, ctxFor('claude', 'x; rm -rf /'));
    assert.equal(response.status, 400);
});
