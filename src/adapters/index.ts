// Driven adapters, one folder per technology. Each implements outbound ports (../ports/outbound).
export * from './memory/index.js';
export * from './supabase/index.js';
export * from './sql/index.js';
export * from './mongodb/index.js';
export * from './dynamodb/index.js';
export * from './firestore/index.js';
export * from './redis/index.js';
export * from './couchdb/index.js';
export * from './elasticsearch/index.js';
export * from './kms/index.js';
export * from './audit/index.js';
