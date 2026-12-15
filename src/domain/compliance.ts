import type {CreateEventInput} from "./event.js";

/** Protection need of data (AM-09). Everything but 'public' is encrypted in C5 mode. */
export type DataClassification = 'public' | 'internal' | 'confidential' | 'strictly-confidential';

/** What a data key belongs to: aggregate fields always, metadata for events (not for snapshots) */
export type KeyScopeSource = Pick<CreateEventInput, 'aggregate_id' | 'aggregate_type'> & { metadata?: Record<string, any> };
