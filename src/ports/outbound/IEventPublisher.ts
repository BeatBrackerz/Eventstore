import type {ITransportAware} from "./ITransportAware.js";
import type {EventRecord, QueryEventsOptions} from "../../domain/index.js";

/**
 * Port: Event Publisher
 * Defines contract for real-time event publishing
 */
export interface IEventPublisher extends ITransportAware {
    subscribe(callback: (event: EventRecord) => void, filter?: QueryEventsOptions): () => void;
}
