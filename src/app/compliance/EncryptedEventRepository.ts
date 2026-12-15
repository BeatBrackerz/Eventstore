import type {CreateEventInput, EventRecord, QueryEventsOptions} from "../../domain/index.js";
import type {IEventRepository, LoadedStream, ReadAllQuery, StreamQuery} from "../../ports/index.js";
import type {ComplianceRuntime} from "./ComplianceRuntime.js";
import {distinct, refs} from "./support.js";

/**
 * Decorator: encrypts events before they are stored and decrypts (and verifies) them when read
 */
export class EncryptedEventRepository implements IEventRepository {
    appendEvents?: IEventRepository['appendEvents'];
    loadStream?: IEventRepository['loadStream'];
    getAggregateStats?: IEventRepository['getAggregateStats'];
    findEventsPage?: IEventRepository['findEventsPage'];
    readAll?: IEventRepository['readAll'];

    constructor(readonly inner: IEventRepository, private readonly c: ComplianceRuntime) {
        if (inner.appendEvents) {
            this.appendEvents = async events => {
                const stored = await inner.appendEvents!(await Promise.all(events.map(e => c.encryptEvent(e))));
                return stored && this.written(stored);
            };
        }
        if (inner.loadStream) {
            this.loadStream = async (query: StreamQuery) => {
                const loaded = await inner.loadStream!(query);
                if (!loaded) return loaded;
                const result: LoadedStream = { snapshot: await c.decryptSnapshot(loaded.snapshot), events: await this.read(loaded.events, 'aggregate') };
                // A destroyed snapshot key: replay the whole stream instead
                if (loaded.snapshot && !result.snapshot) {
                    result.events = await this.read(await inner.findEvents({ aggregate_id: query.aggregateId, aggregate_type: query.aggregateType, to_sequence: query.toSequence }), 'aggregate');
                }
                return result;
            };
        }
        if (inner.getAggregateStats) {
            this.getAggregateStats = async (id, type) => {
                const stats = await inner.getAggregateStats!(id, type);
                if (!stats) return stats;
                return {
                    ...stats,
                    firstEvent: stats.firstEvent && await c.decryptEvent(stats.firstEvent),
                    lastEvent: stats.lastEvent && await c.decryptEvent(stats.lastEvent),
                };
            };
        }
        if (inner.findEventsPage) {
            this.findEventsPage = async (options, offset, limit) => this.read(await inner.findEventsPage!(options, offset, limit), 'aggregate');
        }
        if (inner.readAll) {
            this.readAll = async (query: ReadAllQuery) => {
                const result = await inner.readAll!(query);
                return result && { ...result, events: await this.read(result.events, 'log') };
            };
        }
    }

    async saveEvent(event: CreateEventInput, sequenceNumber: number): Promise<EventRecord> {
        return (await this.written([await this.inner.saveEvent(await this.c.encryptEvent(event), sequenceNumber)]))[0];
    }

    async saveEvents(events: Array<{ event: CreateEventInput; sequenceNumber: number }>): Promise<EventRecord[]> {
        const encrypted = await Promise.all(events.map(async e => ({ event: await this.c.encryptEvent(e.event), sequenceNumber: e.sequenceNumber })));
        return this.written(await this.inner.saveEvents(encrypted));
    }

    async findEvents(options: QueryEventsOptions): Promise<EventRecord[]> {
        return this.read(await this.inner.findEvents(options), 'aggregate');
    }

    async findEventsByAggregate(aggregateId: string, aggregateType: string, fromSequence?: number): Promise<EventRecord[]> {
        return this.read(await this.inner.findEventsByAggregate(aggregateId, aggregateType, fromSequence), 'aggregate');
    }

    async findEventsByType(type: string, limit?: number): Promise<EventRecord[]> {
        return this.read(await this.inner.findEventsByType(type, limit), 'aggregate');
    }

    async findLatestEvent(aggregateId: string, aggregateType: string): Promise<EventRecord | null> {
        const event = await this.inner.findLatestEvent(aggregateId, aggregateType);
        return event && (await this.read([event], 'aggregate'))[0];
    }

    private async written(stored: EventRecord[]): Promise<EventRecord[]> {
        const events = await Promise.all(stored.map(e => this.c.decryptEvent(e)));
        await this.c.audit({
            action: 'event.append', outcome: 'success', actor: this.c.config.actor?.() ?? distinct(events.map(e => e.created_by)).join(','),
            aggregates: refs(events), eventIds: events.map(e => e.id), count: events.length,
        });
        return events;
    }

    private async read(stored: EventRecord[], kind: 'aggregate' | 'log'): Promise<EventRecord[]> {
        const events = await Promise.all(stored.map(e => this.c.decryptEvent(e, kind)));
        if (events.length > 0 && this.c.auditsReads(kind)) {
            await this.c.audit({ action: 'event.read', outcome: 'success', aggregates: refs(events), count: events.length, ...(kind === 'log' ? { detail: 'log' } : {}) });
        }
        return events;
    }
}
