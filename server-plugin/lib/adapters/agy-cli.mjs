/**
 * Google Antigravity through the official Antigravity CLI's ACP server
 * (`agy acp`), the interface Google documents for third-party front ends.
 *
 * Google only allows the subscription inside the unmodified Antigravity
 * runtime; `agy` keeps its own sign-in and transport. One `agy acp` process
 * per CLI install serves every chat. A chat keeps its ACP session while
 * SillyTavern only appends to it: the next request sends just the new user
 * turn, so agy's history (and the provider's prompt cache) carries the rest.
 * Anything else (regenerate, edits, swipes, a changed system prompt, an
 * unfinished assistant turn to continue) starts a fresh session with the
 * whole transcript. A custom agent definition removes agy's coding prompt and
 * tools; the chat's system prompt is appended through agy's session option.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AcpClient, AcpError } from './acp-client.mjs';
import {
    chatTurns,
    cliEnv,
    cliMissing,
    eventsResponse,
    invalidModel,
    isValidModelId,
    prepareWorkDir,
    runCliCommand,
    statusForMessage,
    summarizeStderr,
    transcriptBlocks,
    writeIfChanged,
} from './cli-common.mjs';
import { errorResponse, invalidMessages } from './openai.mjs';

export const id = 'agy-cli';
const LABEL = 'Antigravity CLI';
export const AGENT_NAME = 'omtp-chat';

/** Custom agent: no default prompt sections, no tools, nothing inherited. */
export const AGENT_DEFINITION = `---
name: ${AGENT_NAME}
description: Chat backend for OMTP Model Hub (SillyTavern). No tools; the chat's system prompt is appended to this one.
mainAgent: true
subagent: false
tools: []
inheritCustomizations: false
excludeDefaultComponents: true
---
You write replies for a chat front end and follow the system instructions that come with the session. A message is either the next turn of the chat or a transcript of the conversation so far; write only the reply it asks for.
`;

/** Reasoning levels from weakest to strongest; agy offers a subset. */
const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];
/** `agy models` lists one id per thinking level (`gemini-4-neon-high`). */
const TIER_SUFFIX = /-(low|medium|high|xhigh|max)$/;
const TIER_NAME = /\s*\((?:low|medium|high|xhigh|extra|max)\)$/i;
/** ACP error code agy uses for "Authentication required". */
const AUTH_REQUIRED = -32000;

/** Sessions kept per agy process; the least recently used idle one goes first. */
const MAX_SESSIONS = 32;
/** A chat untouched this long starts over with the full transcript. */
const SESSION_IDLE_MS = 30 * 60_000;
/** An agy process with no turn this long exits. */
const PROCESS_IDLE_MS = 10 * 60_000;

const CLIENT_INFO = Object.freeze({ name: 'omtp-model-hub', title: 'OMTP Model Hub', version: pluginVersion() });

/**
 * @typedef {{id:string, system:string, inlineSystem:string, history:string[], model:string, effort:string,
 *   models:string[], efforts:string[], modelOption:string, effortOption:string, busy:boolean, cancelled:boolean, lastUsed:number}} AgySession
 * @typedef {{key:string, client:AcpClient, workDir:string, sessions:Set<AgySession>, idleTimer:NodeJS.Timeout|null}} AgyAgent
 */

/** @type {Map<string, AgyAgent>} */
const agents = new Map();

function pluginVersion() {
    try {
        return JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || 'unknown';
    } catch {
        return 'unknown';
    }
}

/**
 * agy reads custom agents from its config folder (`~/.gemini/config/agents`).
 * @returns {string}
 */
function agentFile() {
    return path.join(os.homedir(), '.gemini', 'config', 'agents', `${AGENT_NAME}.md`);
}

/**
 * Comparable identity of one chat turn. SillyTavern stores replies trimmed,
 * so text is compared trimmed.
 * @param {{role:string, content:any[]}} turn
 * @returns {string}
 */
function turnKey(turn) {
    const hash = crypto.createHash('sha256').update(turn.role).update('\0');
    let text = '';
    for (const part of turn.content) {
        if (part.type === 'text') {
            text += part.text;
            continue;
        }
        hash.update(text.trim()).update('\0').update(`${part.mediaType || ''}:${part.data || part.url || ''}`).update('\0');
        text = '';
    }
    return hash.update(text.trim()).digest('hex');
}

/**
 * Prompt blocks in ACP's content shape.
 * @param {any[]} blocks
 * @returns {any[]}
 */
function acpBlocks(blocks) {
    return blocks.map((block) => (block.type === 'text'
        ? { type: 'text', text: block.text }
        : { type: 'image', mimeType: block.mediaType, data: block.data }));
}

/**
 * The thinking level agy offers closest to (and not above) `requested`.
 * @param {string} requested
 * @param {string[]} levels
 * @returns {string}
 */
export function pickEffort(requested, levels) {
    const wanted = requested === 'minimal' || requested === 'none' ? 'low' : requested;
    const rank = EFFORT_ORDER.indexOf(wanted);
    if (rank < 0 || levels.length === 0) return '';
    if (levels.includes(wanted)) return wanted;
    const below = levels.filter((level) => EFFORT_ORDER.indexOf(level) >= 0 && EFFORT_ORDER.indexOf(level) < rank);
    return below.length ? below.reduce((a, b) => (EFFORT_ORDER.indexOf(a) > EFFORT_ORDER.indexOf(b) ? a : b)) : levels[0];
}

/**
 * The running agy process for this install, started on first use.
 * @param {{path:string, workDir:string}} cli
 * @returns {AgyAgent}
 */
function agentFor(cli) {
    const key = `${cli.path}\0${cli.workDir}`;
    const existing = agents.get(key);
    if (existing?.client.alive) return existing;
    const client = new AcpClient({
        executable: cli.path,
        args: ['acp', '--agent', AGENT_NAME],
        cwd: cli.workDir,
        env: cliEnv({ AGY_CLI_DISABLE_AUTO_UPDATE: '1' }),
        label: LABEL,
        clientInfo: CLIENT_INFO,
    });
    /** @type {AgyAgent} */
    const agent = { key, client, workDir: cli.workDir, sessions: new Set(), idleTimer: null };
    agents.set(key, agent);
    client.onExited(() => {
        clearTimeout(agent.idleTimer);
        agent.sessions.clear();
        if (agents.get(key) === agent) agents.delete(key);
    });
    return agent;
}

/** @param {AgyAgent} agent */
function stopAgent(agent) {
    if (agents.get(agent.key) === agent) agents.delete(agent.key);
    clearTimeout(agent.idleTimer);
    agent.sessions.clear();
    agent.client.close();
}

/**
 * Restart the idle countdown; it only stops a process with no turn running.
 * @param {AgyAgent} agent
 */
function touchAgent(agent) {
    clearTimeout(agent.idleTimer);
    agent.idleTimer = setTimeout(() => {
        if ([...agent.sessions].some((session) => session.busy)) touchAgent(agent);
        else stopAgent(agent);
    }, PROCESS_IDLE_MS);
    agent.idleTimer.unref();
}

/**
 * @param {AgyAgent} agent
 * @param {AgySession} session
 */
function dropSession(agent, session) {
    if (!agent.sessions.delete(session)) return;
    agent.client.listen(session.id, null);
    agent.client.request('session/close', { sessionId: session.id }).catch(() => {});
}

/**
 * Close stale sessions and keep at most `MAX_SESSIONS - 1`, leaving room for
 * one more.
 * @param {AgyAgent} agent
 */
function sweepSessions(agent) {
    const now = Date.now();
    const idle = [...agent.sessions].filter((session) => !session.busy).sort((a, b) => a.lastUsed - b.lastUsed);
    for (const session of idle) {
        if (now - session.lastUsed > SESSION_IDLE_MS || agent.sessions.size >= MAX_SESSIONS) dropSession(agent, session);
    }
}

/**
 * The idle session whose history this request extends by one user turn
 * (consecutive user messages arrive merged into one), claimed for it.
 * @param {AgyAgent} agent
 * @param {string} system
 * @param {string[]} keys
 * @returns {AgySession|null}
 */
function claimSession(agent, system, keys) {
    for (const session of agent.sessions) {
        if (session.busy || session.system !== system || session.history.length !== keys.length - 1) continue;
        if (!session.history.every((key, index) => key === keys[index])) continue;
        session.busy = true;
        session.cancelled = false;
        return session;
    }
    return null;
}

/**
 * @param {AgyAgent} agent
 * @param {string} system
 * @returns {Promise<AgySession>}
 */
async function openSession(agent, system) {
    const init = await agent.client.ready;
    const appendsSystem = Boolean(init?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append);
    const result = await agent.client.request('session/new', {
        cwd: agent.workDir,
        mcpServers: [],
        ...(system && appendsSystem ? { _meta: { antigravity: { systemPrompt: { append: system } } } } : {}),
    });
    const options = Array.isArray(result?.configOptions) ? result.configOptions : [];
    const modelOption = options.find((option) => option?.category === 'model' || option?.id === 'model');
    const effortOption = options.find((option) => option?.category === 'thought_level' || option?.id === 'thought_level');
    const values = (option) => (Array.isArray(option?.options) ? option.options.map((entry) => String(entry.value)) : []);
    /** @type {AgySession} */
    const session = {
        id: String(result?.sessionId || ''),
        system,
        inlineSystem: appendsSystem ? '' : system,
        history: [],
        model: String(modelOption?.currentValue || ''),
        effort: String(effortOption?.currentValue || ''),
        models: values(modelOption),
        efforts: values(effortOption),
        modelOption: String(modelOption?.id || ''),
        effortOption: String(effortOption?.id || ''),
        busy: true,
        cancelled: false,
        lastUsed: Date.now(),
    };
    if (!session.id) throw new Error(`${LABEL} returned no session id`);
    agent.sessions.add(session);
    return session;
}

/**
 * Select the requested model and thinking level on the session. A tiered id
 * from `agy models` (`gemini-4-neon-high`) picks the level when the request
 * names none.
 * @param {AgyAgent} agent
 * @param {AgySession} session
 * @param {string} requestedModel
 * @param {string} requestedEffort
 */
async function configureSession(agent, session, requestedModel, requestedEffort) {
    let model = requestedModel;
    let effort = requestedEffort;
    const tier = TIER_SUFFIX.exec(model);
    if (!session.models.includes(model) && tier && session.models.includes(model.slice(0, -tier[0].length))) {
        model = model.slice(0, -tier[0].length);
        effort ||= tier[1];
    }
    if (session.modelOption && model !== session.model) {
        if (!session.models.includes(model)) {
            throw new AcpError(`Unknown model ${requestedModel}; this account offers ${session.models.join(', ')}`, -32602);
        }
        await agent.client.request('session/set_config_option', { sessionId: session.id, configId: session.modelOption, value: model });
        session.model = model;
    }
    const level = effort && session.effortOption ? pickEffort(effort, session.efforts) : '';
    if (level && level !== session.effort) {
        await agent.client.request('session/set_config_option', { sessionId: session.id, configId: session.effortOption, value: level });
        session.effort = level;
    }
}

/**
 * @param {unknown} error
 * @returns {{error:string, status:number, end:true}}
 */
function errorEvent(error) {
    const message = error instanceof Error ? error.message : String(error);
    if ((error instanceof AcpError && error.code === AUTH_REQUIRED) || /authentication required/i.test(message)) {
        return {
            error: `${LABEL} is not signed in: run \`agy\` in a terminal on the machine running SillyTavern (${message})`,
            status: 401,
            end: true,
        };
    }
    if (error instanceof AcpError && error.code === -32602) return { error: message, status: 400, end: true };
    return { error: message, status: statusForMessage(message), end: true };
}

/** Async queue of normalized CLI events, filled by ACP notifications. */
class EventQueue {
    constructor() {
        /** @type {any[]} */
        this.items = [];
        /** @type {((result:IteratorResult<any>) => void)[]} */
        this.waiters = [];
        this.ended = false;
    }

    /** @param {any} event */
    push(event) {
        if (this.ended) return;
        const waiter = this.waiters.shift();
        if (waiter) waiter({ value: event, done: false });
        else this.items.push(event);
    }

    end() {
        this.ended = true;
        for (const waiter of this.waiters.splice(0)) waiter({ value: undefined, done: true });
    }

    /** @returns {Promise<IteratorResult<any>>} */
    next() {
        if (this.items.length) return Promise.resolve({ value: this.items.shift(), done: false });
        if (this.ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
    }

    /** @returns {Promise<IteratorResult<any>>} */
    async return() {
        this.items = [];
        this.end();
        return { value: undefined, done: true };
    }

    [Symbol.asyncIterator]() {
        return this;
    }
}

/**
 * Send one prompt and stream its updates. The session stays reusable only
 * after a complete turn of a chat that does not continue an assistant turn;
 * its history then records the turns plus the reply.
 * @param {AgyAgent} agent
 * @param {AgySession} session
 * @param {any[]} prompt
 * @param {{keys:string[], reusable:boolean, signal?:AbortSignal|null}} options
 */
function runTurn(agent, session, prompt, { keys, reusable, signal }) {
    const queue = new EventQueue();
    let reply = '';
    agent.client.listen(session.id, (update) => {
        const text = update?.content?.type === 'text' ? String(update.content.text || '') : '';
        if (!text) return;
        if (update.sessionUpdate === 'agent_message_chunk') {
            reply += text;
            queue.push({ text });
        } else if (update.sessionUpdate === 'agent_thought_chunk') {
            queue.push({ reasoning: text });
        }
    });
    const cancel = () => {
        if (session.cancelled || !session.busy) return;
        session.cancelled = true;
        agent.client.notify('session/cancel', { sessionId: session.id });
    };
    agent.client.request('session/prompt', { sessionId: session.id, prompt: acpBlocks(prompt) })
        .then((result) => {
            const stop = String(result?.stopReason || '');
            if (stop === 'cancelled' || session.cancelled) {
                queue.push({ error: `${LABEL} request cancelled`, status: 499, end: true });
                return false;
            }
            const usage = result?.usage || {};
            const cached = Number(usage.cachedReadTokens) || 0;
            const cacheWrite = Number(usage.cachedWriteTokens) || 0;
            queue.push({
                usage: {
                    prompt: (Number(usage.inputTokens) || 0) + cached + cacheWrite,
                    completion: Number(usage.outputTokens) || 0,
                    cached,
                    cacheWrite,
                    reasoning: Number(usage.thoughtTokens) || 0,
                },
                finish: stop === 'max_tokens' ? 'length' : stop === 'refusal' ? 'content_filter' : 'stop',
                end: true,
            });
            return stop === 'end_turn';
        }, (error) => {
            queue.push(errorEvent(error));
            return false;
        })
        .then((complete) => {
            signal?.removeEventListener('abort', cancel);
            agent.client.listen(session.id, null);
            session.busy = false;
            session.lastUsed = Date.now();
            if (complete && reusable && agent.client.alive) {
                session.history = [...keys, turnKey({ role: 'assistant', content: [{ type: 'text', text: reply }] })];
            } else {
                dropSession(agent, session);
            }
            touchAgent(agent);
            queue.end();
        });
    // Cancel after the prompt is on the wire, or agy would start the turn anyway.
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    return { events: queue, stop: cancel };
}

export async function chat(req, ctx) {
    const cli = ctx?.cli;
    if (!cli?.path) return cliMissing(LABEL, ctx);
    if (!isValidModelId(ctx.model)) return invalidModel(ctx.model);
    const { system, turns } = chatTurns(req?.messages);
    if (turns.length === 0) return invalidMessages();
    if (turns.some((turn) => turn.content.some((part) => part.type === 'image' && !part.data))) {
        return errorResponse(`${LABEL} only accepts inline (data:) images`, {
            status: 400,
            type: 'invalid_request_error',
            code: 'unsupported_content',
        });
    }

    await prepareWorkDir(cli.workDir);
    await writeIfChanged(agentFile(), AGENT_DEFINITION);
    const agent = agentFor(cli);
    try {
        await agent.client.ready;
    } catch (error) {
        stopAgent(agent);
        const event = errorEvent(error);
        return errorResponse(event.error, {
            status: event.status === 502 ? 503 : event.status,
            type: event.status === 401 ? 'authentication_error' : 'upstream_error',
            code: 'cli_error',
        });
    }
    sweepSessions(agent);

    const keys = turns.map(turnKey);
    const continuing = turns[turns.length - 1].role === 'assistant';
    /** @type {AgySession|null} */
    let session = continuing ? null : claimSession(agent, system, keys);
    try {
        /** @type {any[]} */
        let prompt;
        if (session) {
            prompt = turns[turns.length - 1].content;
        } else {
            session = await openSession(agent, system);
            prompt = turns.length === 1 ? [...turns[0].content] : transcriptBlocks(turns);
            if (session.inlineSystem) {
                prompt.unshift({ type: 'text', text: `<system_instructions>\n${session.inlineSystem}\n</system_instructions>\n\n` });
            }
        }
        await configureSession(agent, session, ctx.model, String(req?.reasoning_effort || '').toLowerCase());
        const turn = runTurn(agent, session, prompt, { keys, reusable: !continuing, signal: ctx?.signal });
        return eventsResponse({ req, ctx, label: LABEL, events: turn.events, stop: turn.stop });
    } catch (error) {
        if (session) {
            session.busy = false;
            dropSession(agent, session);
        }
        touchAgent(agent);
        const event = errorEvent(error);
        return errorResponse(event.error, {
            status: event.status,
            type: event.status === 401 ? 'authentication_error' : event.status === 400 ? 'invalid_request_error' : 'upstream_error',
            code: event.status === 400 ? 'invalid_model' : 'cli_error',
        });
    }
}

/** Stop every agy process (plugin shutdown). */
export function closeAgents() {
    for (const agent of [...agents.values()]) stopAgent(agent);
}

/**
 * `agy models` prints `slug<TAB>Display name` per line for the signed-in
 * account, one slug per thinking level; the levels collapse into one model
 * whose id is what the ACP session's model option takes.
 * @param {string} stdout
 * @returns {{id:string, name:string, efforts?:string[]}[]}
 */
export function parseModelList(stdout) {
    /** @type {Map<string, {id:string, name:string, efforts:string[]}>} */
    const models = new Map();
    for (const line of String(stdout || '').split(/\r?\n/)) {
        const [rawSlug, rawName] = line.split('\t');
        const slug = rawSlug?.trim();
        if (!slug || !rawName || !isValidModelId(slug)) continue;
        const tier = TIER_SUFFIX.exec(slug);
        const base = tier ? slug.slice(0, -tier[0].length) : slug;
        const entry = models.get(base) || { id: base, name: rawName.trim().replace(TIER_NAME, ''), efforts: [] };
        if (tier && !entry.efforts.includes(tier[1])) entry.efforts.push(tier[1]);
        models.set(base, entry);
    }
    return [...models.values()].map(({ id: modelId, name, efforts }) => (efforts.length
        ? { id: modelId, name, efforts: EFFORT_ORDER.filter((level) => efforts.includes(level)) }
        : { id: modelId, name }));
}

export async function listModels(ctx) {
    const cli = ctx?.cli;
    if (!cli?.path) throw new Error(`${LABEL} (\`agy\`) is not installed`);
    const cwd = await prepareWorkDir(cli.workDir);
    const { code, stdout, stderr } = await runCliCommand(cli.path, ['models'], {
        cwd,
        env: cliEnv({ AGY_CLI_DISABLE_AUTO_UPDATE: '1' }),
        signal: ctx?.signal,
        label: LABEL,
    });
    if (code !== 0) throw new Error(summarizeStderr(stderr) || summarizeStderr(stdout) || `${LABEL} exited with code ${code}`);
    const models = parseModelList(stdout);
    if (models.length === 0) throw new Error(`${LABEL} listed no models; run \`agy\` in a terminal and sign in`);
    return models;
}

export default { id, chat, listModels };
