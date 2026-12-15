import {randomBytes} from "node:crypto";
import type {CreateEventInput, CreateSnapshotInput, EventRecord, Position, QueryEventsOptions, SnapshotRecord} from "../../domain/index.js";
import type {ReadAllQuery, ReadAllResult} from "../../ports/index.js";

/**
 * Helpers shared by the database adapters (not part of the public API)
 */

/** Time-ordered UUID (version 7), like es_uuid_v7() in sql/eventstore.sql */
export function uuidv7(): string {
    const bytes = randomBytes(16);
    const time = BigInt(Date.now());
    for (let i = 0; i < 6; i++) bytes[i] = Number((time >> BigInt(8 * (5 - i))) & 0xffn);
    bytes[6] = (bytes[6] & 0x0f) | 0x70;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Fixed-width decimal, so that keys sort like numbers */
export function pad(value: number, width = 10): string {
    return String(value).padStart(width, '0');
}

/**
 * Position of an event in a log whose positions are assigned in commit order (all adapters
 * except Supabase/sql/eventstore.sql): the transaction id is the position itself.
 */
export function logPosition(globalPosition: number): Position {
    return { transactionId: String(globalPosition), globalPosition };
}

export function newEventRecord(event: CreateEventInput, sequenceNumber: number, createdAt: string, globalPosition?: number): EventRecord {
    const record: EventRecord = {
        id: uuidv7(),
        type: event.type,
        aggregate_id: event.aggregate_id,
        aggregate_type: event.aggregate_type,
        sequence_number: sequenceNumber,
        version: event.version ?? 1,
        payload: event.payload ?? {},
        metadata: event.metadata ?? {},
        created_at: createdAt,
        created_by: event.created_by,
    };
    if (globalPosition !== undefined) {
        record.transaction_id = String(globalPosition);
        record.global_position = globalPosition;
    }
    return record;
}

export function newSnapshotRecord(snapshot: CreateSnapshotInput, createdAt: string): SnapshotRecord {
    return {
        id: uuidv7(),
        aggregate_id: snapshot.aggregate_id,
        aggregate_type: snapshot.aggregate_type,
        sequence_number: snapshot.sequence_number,
        state: snapshot.state,
        version: snapshot.version ?? 1,
        created_at: createdAt,
    };
}

export interface StreamGroup {
    aggregateId: string;
    aggregateType: string;
    events: CreateEventInput[];
}

/** Events grouped by aggregate, in order of first appearance */
export function groupByStream(events: readonly CreateEventInput[]): StreamGroup[] {
    const groups = new Map<string, StreamGroup>();
    for (const event of events) {
        const key = JSON.stringify([event.aggregate_type, event.aggregate_id]);
        let group = groups.get(key);
        if (!group) groups.set(key, group = { aggregateId: event.aggregate_id, aggregateType: event.aggregate_type, events: [] });
        group.events.push(event);
    }
    return [...groups.values()];
}

/**
 * Build the records of an append, in input order: sequence numbers continue each stream's
 * `last` sequence, global positions continue `lastPosition` (when given).
 */
export function buildAppend(
    events: readonly CreateEventInput[],
    lastSequence: (group: StreamGroup) => number,
    lastPosition?: number,
    createdAt = new Date().toISOString()
): EventRecord[] {
    const next = new Map<string, number>();
    for (const group of groupByStream(events)) next.set(JSON.stringify([group.aggregateType, group.aggregateId]), lastSequence(group));
    let position = lastPosition;
    return events.map(event => {
        const key = JSON.stringify([event.aggregate_type, event.aggregate_id]);
        const sequence = next.get(key)! + 1;
        next.set(key, sequence);
        return newEventRecord(event, sequence, createdAt, position === undefined ? undefined : ++position);
    });
}

/** Filter, order (by sequence number, or by position across aggregates) and limit events */
export function selectEvents(events: readonly EventRecord[], options: QueryEventsOptions): EventRecord[] {
    const result = events.filter(e =>
        (options.aggregate_id === undefined || e.aggregate_id === options.aggregate_id)
        && (options.aggregate_type === undefined || e.aggregate_type === options.aggregate_type)
        && (options.type === undefined || e.type === options.type)
        && (options.from_sequence === undefined || e.sequence_number >= options.from_sequence)
        && (options.to_sequence === undefined || e.sequence_number <= options.to_sequence));
    const direction = options.order === 'desc' ? -1 : 1;
    result.sort((a, b) => direction * (
        options.aggregate_id !== undefined
            ? a.sequence_number - b.sequence_number
            : (a.global_position ?? 0) - (b.global_position ?? 0) || a.created_at.localeCompare(b.created_at) || a.sequence_number - b.sequence_number
    ));
    return options.limit ? result.slice(0, options.limit) : result;
}

/**
 * Result of readAll from the events after `query.after` up to the log's head, in position order.
 * `scanned` holds every event read (also those not matching the filters); `complete` tells whether
 * it reaches the head.
 */
export function readAllResult(query: ReadAllQuery, scanned: readonly EventRecord[], head: number, complete: boolean): ReadAllResult {
    const events: EventRecord[] = [];
    let last = query.after.globalPosition;
    for (const event of scanned) {
        last = event.global_position!;
        if ((query.eventTypes && !query.eventTypes.includes(event.type))
            || (query.aggregateTypes && !query.aggregateTypes.includes(event.aggregate_type))) continue;
        events.push(event);
        if (events.length === query.limit) return { events, next: logPosition(last), done: false };
    }
    return complete
        ? { events, next: logPosition(Math.max(last, head)), done: true }
        : { events, next: logPosition(last), done: false };
}

/** Parse a JSON column that drivers may return as text */
export function parseJson<T>(value: unknown): T {
    return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

/** ISO timestamp from a driver value (Date, ISO text or SQL timestamp text) */
export function isoTimestamp(value: unknown): string {
    if (value instanceof Date) return value.toISOString();
    const text = String(value);
    return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text.replace(' ', 'T')}Z`).toISOString();
}

export function snapshotsNewestFirst(snapshots: SnapshotRecord[]): SnapshotRecord[] {
    return snapshots.sort((a, b) => b.sequence_number - a.sequence_number || b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
}
