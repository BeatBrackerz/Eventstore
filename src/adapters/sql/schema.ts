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
 * es_audit       audit trail (compliance mode, SqlAuditSink): append-only through sqlRoles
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
        ['es_audit', `
  seq ${t.serial},
  at ${t.time} NOT NULL,
  action ${t.name} NOT NULL,
  outcome ${t.name} NOT NULL,
  tenant ${t.name},
  aggregates ${t.text},
  hash ${t.name},
  entry ${t.json} NOT NULL${t.inlineIndex ? `,
  ${t.inlineIndex('es_audit_tenant_idx', 'tenant, at')}` : ''}`],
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
            'CREATE INDEX IF NOT EXISTS es_audit_tenant_idx ON es_audit (tenant, at)',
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
    serial: string;
    tableOptions: string;
    inlineIndex?: (name: string, columns: string) => string;
}

const TYPES: Record<SqlDialectName, DialectTypes> = {
    postgres: { id: 'UUID', name: 'VARCHAR(255)', json: 'JSONB', time: 'TIMESTAMPTZ', text: 'TEXT', serial: 'BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY', tableOptions: '' },
    sqlite: { id: 'TEXT', name: 'TEXT', json: 'TEXT', time: 'TEXT', text: 'TEXT', serial: 'INTEGER PRIMARY KEY AUTOINCREMENT', tableOptions: '' },
    // utf8mb4: 2 x 255 characters stay below InnoDB's 3072-byte key limit (SQL Server: 2 x 200 below 900 bytes)
    mysql: {
        id: 'CHAR(36)', name: 'VARCHAR(255)', json: 'JSON', time: 'DATETIME(3)', text: 'TEXT', serial: 'BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY',
        tableOptions: ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin',
        inlineIndex: (name, columns) => `INDEX ${name} (${columns})`,
    },
    mssql: {
        id: 'CHAR(36)', name: 'NVARCHAR(200)', json: 'NVARCHAR(MAX)', time: 'DATETIME2(3)', text: 'NVARCHAR(MAX)', serial: 'BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY', tableOptions: '',
        inlineIndex: (name, columns) => `INDEX ${name} (${columns})`,
    },
};

/**
 * Least-privilege roles for the SQL adapters' tables (C5 IAM-01/06): es_writer (the application),
 * es_projector (projection worker; also grant it your read model tables) and es_admin (crypto-shredding,
 * key rotation). Grant them to your database users. SQLite has no roles: protect the file instead.
 */
export function sqlRoles(dialect: SqlDialectName): string[] {
    if (dialect === 'sqlite') return [];
    const grants: Array<[role: string, privileges: string, table: string]> = [
        ['es_writer', 'SELECT, INSERT', 'es_events'],
        ['es_writer', 'SELECT, INSERT, UPDATE', 'es_streams'],
        ['es_writer', 'SELECT, UPDATE', 'es_log'],
        ['es_writer', 'SELECT, INSERT, DELETE', 'es_snapshots'],
        ['es_writer', 'SELECT, INSERT', 'es_keys'],
        ['es_writer', 'SELECT, INSERT', 'es_audit'],
        ['es_projector', 'SELECT', 'es_events'],
        ['es_projector', 'SELECT', 'es_log'],
        ['es_projector', 'SELECT', 'es_keys'],
        ['es_projector', 'SELECT, INSERT, UPDATE', 'es_projections'],
        ['es_projector', 'SELECT, INSERT', 'es_audit'],
        ['es_admin', 'SELECT, INSERT, UPDATE, DELETE', 'es_keys'],
        ['es_admin', 'SELECT, INSERT, DELETE', 'es_snapshots'],
    ];
    const roles = ['es_writer', 'es_projector', 'es_admin'];
    const create = roles.map(role => ({
        postgres: `DO $$ BEGIN CREATE ROLE ${role} NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        mysql: `CREATE ROLE IF NOT EXISTS ${role}`,
        mssql: `IF DATABASE_PRINCIPAL_ID(N'${role}') IS NULL CREATE ROLE ${role}`,
    }[dialect]));
    const inherit = {
        postgres: ['GRANT es_writer, es_projector TO es_admin'],
        mysql: ['GRANT es_writer, es_projector TO es_admin'],
        mssql: ['ALTER ROLE es_writer ADD MEMBER es_admin', 'ALTER ROLE es_projector ADD MEMBER es_admin'],
    }[dialect];
    return [...create, ...grants.map(([role, privileges, table]) => `GRANT ${privileges} ON ${table} TO ${role}`), ...inherit];
}

/** Create the roles of {@link sqlRoles} and grant their privileges (idempotent; needs a role that may create roles) */
export async function ensureSqlRoles(executor: SqlExecutor): Promise<void> {
    for (const statement of sqlRoles(executor.dialect)) await executor.query(statement);
}
