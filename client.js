import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {PROVIDERS} from './providers.js';

const encoder = new TextEncoder();

/** An error whose message is safe and useful to show directly in the chat. */
export class ChatError extends Error {}

/** Thrown when the user pressed Stop / Clear or the extension was disabled. */
export class CancelledError extends Error {}

// --- small promise wrappers around the async Gio/Soup callbacks ------------

function sendAsync(session, message, cancellable) {
    return new Promise((resolve, reject) => {
        session.send_async(message, GLib.PRIORITY_DEFAULT, cancellable, (_s, res) => {
            try {
                resolve(session.send_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function readChunk(stream, cancellable) {
    return new Promise((resolve, reject) => {
        // read_bytes_async resolves as soon as *some* data is available, which
        // is exactly what we want for streaming.
        stream.read_bytes_async(8192, GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
            try {
                resolve(s.read_bytes_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

/** Concatenate two Uint8Arrays. */
function concatBytes(a, b) {
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
}

async function readAllText(stream, cancellable, limit = 16384) {
    let data = new Uint8Array(0);
    while (data.length < limit) {
        const bytes = await readChunk(stream, cancellable);
        if (bytes.get_size() === 0)
            break;
        data = concatBytes(data, bytes.get_data());
    }
    return new TextDecoder().decode(data);
}

// --- request building -------------------------------------------------------

function buildRequest(cfg, history) {
    const preset = PROVIDERS[cfg.provider] ?? PROVIDERS.custom;
    const base = cfg.baseUrl.trim().replace(/\/+$/, '');
    const key = cfg.apiKey.trim();
    const model = cfg.model.trim();
    const system = cfg.systemPrompt.trim();

    if (!base)
        throw new ChatError('No API base URL is set. Open the extension settings and fill it in.');
    if (!model)
        throw new ChatError('No model name is set. Open the extension settings and fill it in.');
    if (preset.needsKey && !key)
        throw new ChatError('No API key is set. Open the extension settings and paste your key.');

    if (preset.format === 'anthropic') {
        const body = {
            model,
            max_tokens: cfg.maxTokens,
            stream: true,
            messages: history,
        };
        if (system)
            body.system = system; // Anthropic takes the system prompt as a top-level field
        return {
            format: 'anthropic',
            url: `${base}/messages`,
            headers: {'x-api-key': key, 'anthropic-version': '2023-06-01'},
            body,
        };
    }

    // OpenAI-compatible: system prompt is just the first message.
    const messages = system ? [{role: 'system', content: system}, ...history] : history;
    const headers = key ? {Authorization: `Bearer ${key}`} : {};
    return {
        format: 'openai',
        url: `${base}/chat/completions`,
        headers,
        body: {model, stream: true, messages},
    };
}

// --- response parsing -------------------------------------------------------

function errorText(err) {
    if (typeof err === 'string')
        return err;
    return err?.message ?? JSON.stringify(err);
}

/** Turn a failed HTTP response into a human-readable sentence. */
function describeHttpError(status, bodyText, reason, retryAfter) {
    let detail = '';
    try {
        let obj = JSON.parse(bodyText);
        if (Array.isArray(obj))  // Gemini wraps errors in an array
            obj = obj[0];
        detail = errorText(obj?.error ?? obj?.message ?? '');
    } catch {
        detail = bodyText.slice(0, 300).trim();
    }

    let head;
    if (status === 401 || status === 403)
        head = `Authentication failed (HTTP ${status}). Check your API key in the extension settings.`;
    else if (status === 404)
        head = 'Not found (HTTP 404). Check the base URL and the model name.';
    else if (status === 429)
        head = `Rate limit or quota reached (HTTP 429).${retryAfter ? ` Try again in ${retryAfter}s.` : ' Wait a bit and try again.'}`;
    else if (status === 400 || status === 422)
        head = `The provider rejected the request (HTTP ${status}).`;
    else if (status >= 500)
        head = `The provider had a server problem (HTTP ${status}). Try again shortly.`;
    else
        head = `Unexpected response: HTTP ${status} ${reason ?? ''}`.trim();

    return detail ? `${head}\n${detail}` : head;
}

/**
 * Interpret one SSE "data:" payload.
 * Returns {text?, done?}; throws ChatError if the stream carries an error.
 */
function parseData(format, payload) {
    if (payload === '[DONE]')
        return {done: true};

    let obj;
    try {
        obj = JSON.parse(payload);
    } catch {
        return {}; // keep-alives and other junk are ignored
    }

    if (obj.error)
        throw new ChatError(`The provider reported an error: ${errorText(obj.error)}`);

    if (format === 'anthropic') {
        if (obj.type === 'content_block_delta' && obj.delta?.type === 'text_delta')
            return {text: obj.delta.text};
        if (obj.type === 'message_stop')
            return {done: true};
        return {};
    }

    const text = obj.choices?.[0]?.delta?.content;
    return {text: typeof text === 'string' ? text : ''};
}

// --- the client -------------------------------------------------------------

export class ChatClient {
    constructor() {
        // `timeout` is per socket I/O operation, not the total request time,
        // so long streams are fine; a stalled server is not.
        this._session = new Soup.Session({
            user_agent: 'gnome-shell-ai-chat/1',
            timeout: 120,
        });
        this._cancellable = null;
    }

    cancel() {
        this._cancellable?.cancel();
    }

    destroy() {
        this.cancel();
        this._session?.abort();
        this._session = null;
    }

    /**
     * Stream a reply. Calls onDelta(text) for every chunk.
     * Resolves when finished; rejects with ChatError or CancelledError.
     */
    async stream(cfg, history, onDelta) {
        // A newer request supersedes any older one still winding down.
        this._cancellable?.cancel();
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;

        let inputStream = null;
        try {
            const session = this._session;
            if (!session)
                throw new CancelledError();

            const req = buildRequest(cfg, history);
            const message = Soup.Message.new('POST', req.url);
            if (!message)
                throw new ChatError(`"${req.url}" is not a valid URL. Check the API base URL in the settings.`);

            const headers = message.get_request_headers();
            for (const [name, value] of Object.entries(req.headers))
                headers.append(name, value);
            message.set_request_body_from_bytes(
                'application/json',
                new GLib.Bytes(encoder.encode(JSON.stringify(req.body))));

            inputStream = await sendAsync(session, message, cancellable);

            const status = message.get_status();
            if (status < 200 || status >= 300) {
                const bodyText = await readAllText(inputStream, cancellable);
                const retryAfter = message.get_response_headers().get_one('Retry-After');
                throw new ChatError(describeHttpError(
                    status, bodyText, message.get_reason_phrase(), retryAfter));
            }

            await this._readEvents(inputStream, req.format, cancellable, onDelta);
        } catch (e) {
            if (cancellable.is_cancelled() || e instanceof CancelledError)
                throw new CancelledError();
            if (e instanceof ChatError)
                throw e;
            // Anything else is a Gio/Soup error: DNS failure, refused connection, TLS, timeout...
            throw new ChatError(
                `Could not reach the server: ${e?.message ?? e}\nCheck your network connection and the API base URL.`);
        } finally {
            if (this._cancellable === cancellable)
                this._cancellable = null;
            // Close asynchronously so we can never block the shell's main loop.
            inputStream?.close_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
                try {
                    s.close_finish(res);
                } catch {
                    // already closed or aborted; nothing to do
                }
            });
        }
    }

    async _readEvents(stream, format, cancellable, onDelta) {
        // GJS's TextDecoder does not support {stream: true}, so we split on
        // raw newline bytes (0x0A) first. 0x0A can never appear inside a
        // multi-byte UTF-8 sequence, so decoding whole lines is always safe.
        let pending = new Uint8Array(0);
        let received = false;
        let stray = ''; // non-SSE text, shown if we never got any content
        let finished = false;
        const dec = new TextDecoder();

        const processLine = line => {
            if (!line.startsWith('data:')) {
                const isSseMeta = !line || line.startsWith(':') || line.startsWith('event:') ||
                    line.startsWith('id:') || line.startsWith('retry:');
                if (!isSseMeta && stray.length < 300)
                    stray += line;
                return;
            }
            const r = parseData(format, line.slice(5).trim());
            if (r.text) {
                received = true;
                onDelta(r.text);
            }
            if (r.done)
                finished = true;
        };

        while (!finished) {
            const bytes = await readChunk(stream, cancellable);
            if (bytes.get_size() === 0)
                break; // EOF
            pending = concatBytes(pending, bytes.get_data());

            const lastNl = pending.lastIndexOf(10);
            if (lastNl < 0)
                continue; // no complete line yet
            const text = dec.decode(pending.subarray(0, lastNl));
            pending = pending.slice(lastNl + 1);

            for (const line of text.split('\n')) {
                processLine(line.trimEnd()); // trimEnd drops the \r of \r\n
                if (finished)
                    break;
            }
        }
        if (!finished && pending.length > 0)
            processLine(dec.decode(pending).trim());

        if (!received) {
            throw new ChatError(
                `The model returned an empty response.${stray ? `\nServer said: ${stray.slice(0, 300)}` : ''}`);
        }
    }
}
