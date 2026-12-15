import type {SqlDialectName, SqlExecutor} from "./SqlClient.js";

/**
 * Tables of the SQL adapters (PostgreSQL, MySQL/MariaDB, SQLite, SQL Server).
 *
 * es_events      events; global_position is assigned in commit order (see SqlEventRepository)
 * es_streams     last sequence number of every aggregate
 * es_log         the log's head: one row, locked by every append, so appends commit in position order
 * es_snapshots   snapshots
 * es_projections checkpoints of projections (SqlReadModelStore)
 * es_keys        wrapped data encryption keys (compliance mode, SqlKeyStore)
 *
 * Supabase keeps using sql/eventstore.sql: these tables have their own names and do not collide.
 */
export function sqlSchema(dialect: SqlDialectName): string[] {
    const t = TYPES[dialect];
    const tables: Array<[string, string]> = [
        ['es_events', `
  id ${t.id} NOT NULL PRIMARY KEY,
  type ${t.name} NOT NULL,
  aggregate_id ${t.name} NOT NULL,
  aggregate_type ${t.name} NOT NULL,
  sequence_number INTEGER NOT NULL,
  version INTEGER NOT NULL,
  payload ${t.json} NOT NULL,
  metadata ${t.json} NOT NULL,
  created_at ${t.time} NOT NULL,
  created_by ${t.name} NOT NULL,
  global_position BIGINT NOT NULL,
  CONSTRAINT es_events_stream_uq UNIQUE (aggregate_type, aggregate_id, sequence_number),
  CONSTRAINT es_events_position_uq UNIQUE (global_position)${t.inlineIndex ? `,
  ${t.inlineIndex('es_events_type_idx', 'type, global_position')}` : ''}`],
        ['es_streams', `
  aggregate_type ${t.name} NOT NULL,
  aggregate_id ${t.name} NOT NULL,
  last_sequence INTEGER NOT NULL,
  PRIMARY KEY (aggregate_type, aggregate_id)`],
        ['es_log', `
  id INTEGER NOT NULL PRIMARY KEY,
  head BIGINT NOT NULL`],
        ['es_snapshots', `
  id ${t.id} NOT NULL PRIMARY KEY,
  aggregate_id ${t.name} NOT NULL,
  aggregate_type ${t.name} NOT NULL,
  sequence_number INTEGER NOT NULL,
  state ${t.json} NOT NULL,
  version INTEGER NOT NULL,
  created_at ${t.time} NOT NULL${t.inlineIndex ? `,
  ${t.inlineIndex('es_snapshots_stream_idx', 'aggregate_type, aggregate_id, sequence_number')}` : ''}`],
        ['es_keys', `
  key_id ${t.id} NOT NULL PRIMARY KEY,
  scope CHAR(64) NOT NULL,
  wrapped_key ${t.text} NOT NULL,
  kek_id ${t.text} NOT NULL,
  created_at ${t.time} NOT NULL${t.inlineIndex ? `,
  ${t.inlineIndex('es_keys_scope_idx', 'scope, created_at')}` : ''}`],
        ['es_projections', `
  name ${t.name} NOT NULL PRIMARY KEY,
  version INTEGER NOT NULL,
  transaction_id VARCHAR(30) NOT NULL,
  position BIGINT NOT NULL,
  updated_at ${t.time} NOT NULL`],
    ];

    const statements = tables.map(([name, body]) => dialect === 'mssql'
        ? `IF OBJECT_ID(N'${name}', N'U') IS NULL CREATE TABLE ${name} (${body}\n)`
        : `CREATE TABLE IF NOT EXISTS ${name} (${body}\n)${t.tableOptions}`);

    if (!t.inlineIndex) {
        statements.push(
            'CREATE INDEX IF NOT EXISTS es_events_type_idx ON es_events (type, global_position)',
            'CREATE INDEX IF NOT EXISTS es_snapshots_stream_idx ON es_snapshots (aggregate_type, aggregate_id, sequence_number)',
            'CREATE INDEX IF NOT EXISTS es_keys_scope_idx ON es_keys (scope, created_at)',
        );
    }

    statements.push({
        postgres: 'INSERT INTO es_log (id, head) VALUES (1, 0) ON CONFLICT (id) DO NOTHING',
        sqlite: 'INSERT INTO es_log (id, head) VALUES (1, 0) ON CONFLICT (id) DO NOTHING',
        mysql: 'INSERT IGNORE INTO es_log (id, head) VALUES (1, 0)',
        mssql: 'IF NOT EXISTS (SELECT 1 FROM es_log WHERE id = 1) INSERT INTO es_log (id, head) VALUES (1, 0)',
    }[dialect]);
    return statements;
}

/** Create the tables if they do not exist (idempotent). Run once at deployment, with a role that may create tables. */
export async function ensureSqlSchema(executor: SqlExecutor): Promise<void> {
    for (const statement of sqlSchema(executor.dialect)) await executor.query(statement);
}

interface DialectTypes {
    id: string;
    name: string;
    json: string;
    time: string;
    text: string;
    tableOptions: string;
    inlineIndex?: (name: string, columns: string) => string;
}

const TYPES: Record<SqlDialectName, DialectTypes> = {
    postgres: { id: 'UUID', name: 'VARCHAR(255)', json: 'JSONB', time: 'TIMESTAMPTZ', text: 'TEXT', tableOptions: '' },
    sqlite: { id: 'TEXT', name: 'TEXT', json: 'TEXT', time: 'TEXT', text: 'TEXT', tableOptions: '' },
    // utf8mb4: 2 x 255 characters stay below InnoDB's 3072-byte key limit (SQL Server: 2 x 200 below 900 bytes)
    mysql: {
        id: 'CHAR(36)', name: 'VARCHAR(255)', json: 'JSON', time: 'DATETIME(3)', text: 'TEXT',
        tableOptions: ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin',
        inlineIndex: (name, columns) => `INDEX ${name} (${columns})`,
    },
    mssql: {
        id: 'CHAR(36)', name: 'NVARCHAR(200)', json: 'NVARCHAR(MAX)', time: 'DATETIME2(3)', text: 'NVARCHAR(MAX)', tableOptions: '',
        inlineIndex: (name, columns) => `INDEX ${name} (${columns})`,
    },
};
