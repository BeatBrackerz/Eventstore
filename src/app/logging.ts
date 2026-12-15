import type {ILogger} from "../ports/index.js";

/** The platform console, used when no logger is configured */
export const consoleLogger: ILogger = {
    warn: (message, context) => console.warn(`eventstore: ${message}`, context ?? ''),
    error: (message, context) => console.error(`eventstore: ${message}`, context ?? ''),
};

/**
 * What may be logged about an error: with `redact` (compliance mode) only its name and code, as
 * messages of databases and handlers can quote stored values; otherwise also the message
 */
export function errorContext(err: unknown, redact: boolean): Record<string, unknown> {
    const error = err as { name?: unknown; code?: unknown; message?: unknown } | null | undefined;
    const name = typeof error?.name === 'string' ? error.name : typeof err;
    const code = error?.code !== undefined ? { code: String(error.code) } : {};
    return redact ? { error: name, ...code } : { error: name, ...code, message: typeof error?.message === 'string' ? error.message : String(err) };
}

/** Logger and redaction setting of one event store, handed to its components */
export interface Logging {
    logger: ILogger;
    redact: boolean;
}

export function logError(logging: Logging, message: string, err: unknown, context: Record<string, unknown> = {}): void {
    logging.logger.error(message, { ...context, ...errorContext(err, logging.redact) });
}
