/**
 * Minimal Agent Client Protocol (https://agentclientprotocol.com) client over
 * an agent's stdio: newline-delimited JSON-RPC 2.0.
 *
 * The client declares no file-system or terminal capabilities and refuses
 * every permission request, so the agent can only answer in text.
 */
import readline from 'node:readline';
import { spawnCli, summarizeStderr, terminate } from './cli-common.mjs';

/** Bytes of stderr kept for error messages. */
const STDERR_LIMIT = 16_384;
/** JSON-RPC "method not found". */
const METHOD_NOT_FOUND = -32601;

/** A JSON-RPC error returned by the agent. */
export class AcpError extends Error {
    /**
     * @param {string} message
     * @param {number} code
     * @param {unknown} [data]
     */
    constructor(message, code, data) {
        super(message);
        this.name = 'AcpError';
        this.code = code;
        this.data = data;
    }
}

export class AcpClient {
    /**
     * @param {{executable:string, args:string[], cwd:string, env:Record<string, string|undefined>, label:string, clientInfo:{name:string, title?:string, version:string}}} options
     */
    constructor({ executable, args, cwd, env, label, clientInfo }) {
        this.label = label;
        this.clientInfo = clientInfo;
        /** @type {Map<number, {resolve:(value:any) => void, reject:(error:Error) => void}>} */
        this.pending = new Map();
        /** @type {Map<string, (update:any) => void>} */
        this.listeners = new Map();
        this.nextId = 1;
        this.stderr = '';
        /** @type {Error|null} */
        this.exitError = null;
        /** @type {Set<() => void>} */
        this.exitHandlers = new Set();

        this.child = spawnCli(executable, args, { cwd, env });
        this.child.stderr.setEncoding('utf8');
        this.child.stderr.on('data', (chunk) => {
            if (this.stderr.length < STDERR_LIMIT) this.stderr += chunk;
        });
        this.child.stdin.on('error', () => {});
        this.child.once('error', (error) => this.onExit(new Error(`${label} could not start: ${error.message}`)));
        this.child.once('close', (code, signal) => this.onExit(new Error(
            summarizeStderr(this.stderr) || `${label} exited with code ${code ?? signal ?? 'unknown'}`,
        )));
        readline.createInterface({ input: this.child.stdout, crlfDelay: Infinity })
            .on('line', (line) => this.onLine(line));

        /** @type {Promise<any>} the agent's `initialize` result */
        this.ready = this.request('initialize', {
            protocolVersion: 1,
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
            clientInfo,
        });
        // A failed start surfaces through the first caller awaiting `ready`.
        this.ready.catch(() => {});
    }

    /** Whether the agent process is still running. */
    get alive() {
        return this.exitError === null;
    }

    /**
     * @param {string} method
     * @param {any} params
     * @returns {Promise<any>}
     */
    request(method, params) {
        if (this.exitError) return Promise.reject(this.exitError);
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.send({ jsonrpc: '2.0', id, method, params });
        });
    }

    /**
     * @param {string} method
     * @param {any} params
     */
    notify(method, params) {
        if (this.exitError) return;
        this.send({ jsonrpc: '2.0', method, params });
    }

    /**
     * Route a session's `session/update` notifications to `listener`.
     * @param {string} sessionId
     * @param {((update:any) => void)|null} listener null removes it
     */
    listen(sessionId, listener) {
        if (listener) this.listeners.set(sessionId, listener);
        else this.listeners.delete(sessionId);
    }

    /**
     * Run `handler` once the agent process has exited.
     * @param {() => void} handler
     */
    onExited(handler) {
        if (this.exitError) handler();
        else this.exitHandlers.add(handler);
    }

    close() {
        terminate(this.child);
    }

    /** @param {any} message */
    send(message) {
        this.child.stdin.write(`${JSON.stringify(message)}\n`);
    }

    /** @param {string} line */
    onLine(line) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) return;
        let message;
        try {
            message = JSON.parse(trimmed);
        } catch {
            return;
        }
        if (message.method && message.id !== undefined && message.id !== null) {
            this.answer(message);
            return;
        }
        if (message.method) {
            if (message.method === 'session/update') {
                this.listeners.get(String(message.params?.sessionId || ''))?.(message.params?.update);
            }
            return;
        }
        const waiter = this.pending.get(message.id);
        if (!waiter) return;
        this.pending.delete(message.id);
        if (message.error) {
            waiter.reject(new AcpError(String(message.error.message || 'ACP error'), Number(message.error.code) || 0, message.error.data));
        } else {
            waiter.resolve(message.result ?? null);
        }
    }

    /**
     * Requests from the agent: refuse every permission and decline anything
     * this client did not advertise.
     * @param {any} message
     */
    answer(message) {
        if (message.method === 'session/request_permission') {
            this.send({ jsonrpc: '2.0', id: message.id, result: { outcome: { outcome: 'cancelled' } } });
            return;
        }
        this.send({ jsonrpc: '2.0', id: message.id, error: { code: METHOD_NOT_FOUND, message: `${message.method} is not supported` } });
    }

    /** @param {Error} error */
    onExit(error) {
        if (this.exitError) return;
        this.exitError = error;
        for (const waiter of this.pending.values()) waiter.reject(error);
        this.pending.clear();
        this.listeners.clear();
        for (const handler of this.exitHandlers) handler();
        this.exitHandlers.clear();
    }
}
