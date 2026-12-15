import type {ILogger} from "../../ports/index.js";

/** The platform console, for adapters without a configured logger */
export const consoleLogger: ILogger = {
    warn: (message, context) => console.warn(`eventstore: ${message}`, context ?? ''),
    error: (message, context) => console.error(`eventstore: ${message}`, context ?? ''),
};

/** Name and code of an error, plus its message unless `redact` (messages of other systems can quote stored values) */
export function errorContext(err: unknown, redact: boolean): Record<string, unknown> {
    const error = err as { name?: unknown; code?: unknown; message?: unknown } | null | undefined;
    const name = typeof error?.name === 'string' ? error.name : typeof err;
    const code = error?.code !== undefined ? { code: String(error.code) } : {};
    return redact ? { error: name, ...code } : { error: name, ...code, message: typeof error?.message === 'string' ? error.message : String(err) };
}
