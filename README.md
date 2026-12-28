# BidLab

BidLab collects metrics from two simulated ad bidders and stores them as time series.
Both bidders see the same auctions. Bidder A sends its normal bid. Bidder B asks a bid shading
agent for a lower price first. The series show what the agent changes: price paid (CPM),
win rate and response time.

All auctions are simulated. The project uses only public specifications.

## Status

| Part | State |
| --- | --- |
| REST API, database, sensor keys | done |
| Data generator with the auction simulation | done |
| Web interface | planned |
| Bidder container that follows the IAB Tech Lab ARTF v1.0 specification | planned |

## Run it locally

You need Node.js 24 or newer and PostgreSQL 15 or newer.

```bash
npm ci
createdb bidlab
cp .env.example .env            # set DATABASE_URL and ADMIN_PASSWORD
node --env-file=.env server/main.ts
node --env-file=.env generator/demo.ts --api http://localhost:3000
```

The server creates the tables and the administrator account at the first start.
Later changes of `ADMIN_PASSWORD` do not change an existing account; use `PUT /api/auth/password`.
The demo command creates 5 series with 48 points each, only through the API. It saves the sensor
keys in `sensors.local.json`, which Git ignores.

## Data generator

```bash
export BIDLAB_API_KEY=...        # shown once, when you register the sensor
node generator/cli.ts backfill --api http://localhost:3000 --metric cpm --bidder shaded --count 48 --every 30m
node generator/cli.ts live --api http://localhost:3000 --metric win-rate --every 5s
node generator/cli.ts live --api http://localhost:3000 --source sine --min 0 --max 10 --period 1h
```

`node generator/cli.ts --help` lists every option.

## Tests

```bash
createdb bidlab_test
TEST_DATABASE_URL=postgres://localhost/bidlab_test npm test     # deletes all data in this database
npm run test:contract                                           # only the contract tests, on the same database
npm run test:mutants                                            # breaks the server on purpose and runs them again
node contract/zai-tests.mjs --app http://localhost:3000 --user admin --pass '...' --stage E1
```

The tests in `test/contract/` check the API from outside, over HTTP. Each test stands for one class of
inputs that must get the same answer, with extra tests on both sides of every limit. Every response is
compared with the schema in `contract/zai-api-26z.yaml`, and the last test fails when a status from that file
was never seen.

`npm run test:mutants` adds one fault at a time to a copy of the code, for example "max is not checked", and
expects the contract tests to fail. It fails when a fault goes unnoticed.

The contract tests also run against a deployed application. They delete the series that they create:

```bash
CONTRACT_API_URL=https://bidlab.onrender.com ADMIN_USERNAME=admin ADMIN_PASSWORD='...' npm run test:contract
```

## Database

```mermaid
erDiagram
  admins ||--o{ sessions : opens
  series ||--o{ sensors : receives
  series ||--o{ measurements : groups
  sensors |o--o{ measurements : sends
  admins { bigint id PK
    text username UK
    text password_hash }
  sessions { bytea token_hash PK
    bigint admin_id FK
    timestamptz expires_at }
  series { bigint id PK
    text name
    float8 min_value
    float8 max_value
    text color
    text icon
    text unit }
  sensors { bigint id PK
    text name
    bigint series_id FK
    bytea key_hash UK
    timestamptz created_at }
  measurements { bigint id PK
    bigint series_id FK
    bigint sensor_id FK
    float8 value
    timestamptz measured_at }
```

Deleting a series deletes its sensors and measurements. Deleting a sensor keeps its measurements.

## Security

- Passwords are stored as Argon2id hashes.
- Session tokens and sensor keys are random 32-byte values. The database keeps only their SHA-256 hashes.
- Sessions last 8 hours. A password change closes all other sessions.
- All SQL uses parameters.
