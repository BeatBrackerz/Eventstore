# Architecture

`@beatbrackerz/eventstore` follows the hexagonal architecture (ports and adapters). The application core knows nothing about Supabase, SQL, MongoDB, Redis, Elasticsearch or a KMS: it talks to the outside world only through ports, and adapters implement those ports for one technology each. The rules below are enforced by [`test/unit/architecture.test.ts`](test/unit/architecture.test.ts) on every CI run.

```mermaid
flowchart LR
    caller["Your application"]
    subgraph hexagon["Hexagon"]
        direction LR
        in["ports/inbound<br/>IEventStore · IProjections<br/>IReadModels · ICompliance"]
        app["app<br/>EventStore · ProjectionEngine · ReadModels<br/>AggregateCache · compliance/*"]
        out["ports/outbound<br/>IEventRepository · ISnapshotRepository<br/>ISequenceRepository · IEventPublisher<br/>ICacheService · IReadModelStore<br/>IKeyProvider · IKeyStore · IAuditSink<br/>ILogger · ITransportAware"]
        domain["domain<br/>events · snapshots · read models<br/>positions · errors"]
        in --> app --> out
        app --> domain
        out --> domain
    end
    adapters["adapters/&lt;technology&gt;<br/>supabase · sql · mongodb · dynamodb · firestore<br/>redis · couchdb · elasticsearch · memory<br/>kms · audit"]
    composition["composition<br/>createEventStore · create…EventStore<br/>createCacheService"]
    caller --> in
    adapters -. implement .-> out
    composition --> app & adapters
```

## Layers

| Layer | Folder | Contains | May depend on |
|---|---|---|---|
| Domain | `src/domain/` | Event, snapshot and read model types, positions, pure domain logic (`applyChange`, `filterConditions`, …), errors (`EventStoreError`, `ProjectionError`, `IntegrityError`) | nothing |
| Ports | `src/ports/inbound/` | Driving ports – what applications call: `IEventStore`, `IProjections`, `IReadModels`, `ICompliance` and their parameter/result types | domain, ports |
| | `src/ports/outbound/` | Driven ports – what the application needs: repositories, cache, publisher, read model store, key provider, key store, audit sink | domain, ports |
| Application | `src/app/` | Use cases implementing the inbound ports: `EventStore`, `ProjectionEngine`, `ReadModels`, `AggregateCache`, compliance (`ComplianceRuntime`, `ComplianceService`, encrypting decorators of the outbound ports) | domain, ports – and platform standards only (ECMAScript, Web Crypto, timers, `console`) |
| Adapters | `src/adapters/<technology>/` | Implementations of outbound ports for one technology | domain, ports, `adapters/shared`, its own folder |
| Composition root | `src/composition/` | Factories that wire adapters into the application (`createEventStore`, `createSqlEventStore`, …, `createCacheService`) | everything |

Further rules:
- **No runtime dependencies on packages.** Drivers and SDKs (`pg`, `mongodb`, `ioredis`, `@supabase/supabase-js`, AWS/Azure/Google SDKs, …) are imported as types only. Adapters receive clients through structural `*Like` interfaces, so users install only the driver they use.
- **The application core is runtime-neutral.** It uses no `node:*` modules: the compliance cryptography runs on the Web Crypto API (`globalThis.crypto`) and a portable SHA-256, so the core runs on Node.js, Deno, Bun and edge runtimes.
- **Optional port methods are capabilities.** Outbound ports mark fast paths and extras as optional (`appendEvents`, `loadStream`, `readAll`, `ICacheService.stats`, …). The application checks for them instead of checking adapter classes: there is no `instanceof <Adapter>` in the core.
- **Cross-cutting concerns are decorators of ports.** The compliance mode wraps outbound ports (`EncryptedEventRepository`, `EncryptedSnapshotRepository`, `EncryptingCacheService`) and the audit trail is itself a port (`IAuditSink`); `HashChainedAuditSink` is an application-layer decorator of that port, so the hash chain works with every audit adapter.
- **Capabilities are optional port members, not type checks.** Adapters report what they can do: `transport()` (`ITransportAware`, checked by the C5 mode), `query()` / `lastHash()` on audit sinks, `enabled` / `stats()` on caches.
- **Logging is a port.** Adapters and the application report handled errors to `ILogger` (`EventStoreConfig.logger`), never to `console` directly; the C5 mode redacts the messages.

## Conventions

- **Ports** are interfaces named `I<Name>`, one per file in `ports/inbound/` or `ports/outbound/`.
- **Adapters** live in one folder per technology (`kms` and `audit` group small providers by role). Each folder has:
  - `<Technology>Client.ts` – the structural client contract (`*Like`), adapter options and helpers shared by the folder's adapters (e.g. `SqlClient.ts`, `MongoClient.ts`, `DynamoDbClient.ts`)
  - one file per port implementation, named `<Technology><Port>`: `SqlEventRepository`, `SqlSequenceRepository`, `SqlSnapshotRepository`, `SqlReadModelStore`, `SqlKeyStore`, …
  - `index.ts` – exports the adapters and the public client types only, never internal helpers
- **Application** files hold one class each; helpers shared within a feature live in a support module (`projectionSupport.ts`, `compliance/support.ts`, `compliance/crypto.ts`).
- **Public API:** everything is exported from `src/index.ts`, layer by layer. Internal modules (support files, `adapters/shared`) are not exported.

## Adding a database

1. Create `src/adapters/<technology>/` with `<Technology>Client.ts` (the `*Like` interface of the driver and the options).
2. Implement `IEventRepository`, `ISequenceRepository` and `ISnapshotRepository` (and `IReadModelStore`, `IKeyStore` if the database should hold read models and data keys), one file each, using `adapters/shared/records.ts` for record building and log positions.
3. Export them from the folder's `index.ts` and add the folder to `src/adapters/index.ts`.
4. Add a factory to `src/composition/createEventStores.ts`.
5. Run the backend contract against it: add a `backendContract(...)` entry to `test/integration/databases.test.ts` (and a service to the `databases` CI job).

The contract (`test/support/contract.ts`) checks the behaviour every backend must show: atomic appends with gap-free sequence numbers, concurrency, snapshots, `readAll` in commit order, exactly-once projections, key store and the C5 mode.
