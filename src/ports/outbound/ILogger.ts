/**
 * Port: Logger – where the event store reports errors it handles itself (cache failures, projection
 * errors in the background, dropped realtime events). In the compliance mode the context carries only
 * error names and codes, never messages of other systems, which may quote stored data (OPS-11).
 */
export interface ILogger {
    warn(message: string, context?: Record<string, unknown>): void;
    error(message: string, context?: Record<string, unknown>): void;
}
