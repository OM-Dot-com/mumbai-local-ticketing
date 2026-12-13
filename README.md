                     # Observability Hackathon 2026 - Track 3 Starter Kit

**Mumbai Local Ticketing**: MySQL 8 + 5 FastAPI services + an *empty* LGTM stack
(Loki, Grafana, Tempo, Prometheus, OpenTelemetry Collector).

The apps ship **without** OpenTelemetry tracing, `/metrics` endpoints, dashboards,
alert rules or `mcp-grafana` configs. Building and proving all of that is the
hackathon task. Read [`PROBLEM_STATEMENT.md`](PROBLEM_STATEMENT.md) first.

| Service | Port | Database |
|---|---|---|
| booking-service | 8001 | booking_db |
| seat-service | 8002 | seat_db |
| payment-service | 8003 | payment_db |
| notification-service | 8004 | notification_db |
| mock-gateway (payment gateway) | 8005 | none |

| Observability | Port |
|---|---|
| Grafana (anonymous admin) | 3000 |
| Prometheus | 9090 |
| Tempo | 3200 |
| Loki | 3100 |
| OTel Collector (OTLP gRPC / HTTP) | 4317 / 4318 |

Flow: `booking -> seat (DB) -> payment -> mock-gateway`, then `-> notification` (best effort).
Contracts and rules: [`docs/shared-contracts.md`](docs/shared-contracts.md), [`docs/business-rules.md`](docs/business-rules.md) (BR1-BR4).

## Mumbai Local seed data (INR)

Seeded by `services/seat-service/seed.sql`, each corridor has 100 numbered slots:

| Event | Corridor | Slots |
|---|---|---|
| 1 | Western Line: Churchgate - Virar | `W001..W100` (+ legacy `A1..A5`, `B1..B5`) |
| 2 | Central Line: CSMT - Kalyan | `C001..C100` |
| 3 | Harbour Line: CSMT - Panvel | `H001..H100` |

Default fare: `SEAT_PRICE=35.00` (INR).

## Run it

```
cp .env.example .env
docker compose up --build
docker compose ps        # everything should be healthy
```

Reset / re-seed the database (wipes all bookings and payments):
```
docker compose down -v
docker compose up --build
```

Quick check:
```
curl http://localhost:8002/api/v1/events/1/seats
curl -X POST http://localhost:8001/api/v1/bookings -H "Content-Type: application/json" \
  -d '{"eventId":1,"seats":["A1"],"customerEmail":"demo@example.com"}'
curl -X POST http://localhost:8001/api/v1/bookings/<bookingId>/pay -H "Idempotency-Key: demo-1"
```
`201 HELD` followed by `200 CONFIRMED` means the whole chain works.

## Generate traffic

```
pip install httpx
python scripts/rush_hour_sim.py --mode steady --rps 2
python scripts/rush_hour_sim.py --mode rush   --rps 5
python scripts/rush_hour_sim.py --mode chaos  --rps 8 --duration 120
```
`rush` adds contended seats and duplicate-key retries; `chaos` also adds expired-hold payments.

## Fault injection (for judges / demos)

Payment gateway modes: `curl -X POST localhost:8005/admin/mode -H "Content-Type: application/json" -d '{"mode":"flaky"}'`

| Mode | Behaviour |
|---|---|
| `ok` | Always approves |
| `down` | Always 503 |
| `slow` | 10 s delay, then approves |
| `flaky` | ~27% 503s plus random latency spikes |
| `limbo` | 12 s+ delay, then APPROVED (can outlive the seat hold) |
| `mystery` | Hidden mix of random delay and 503s |

Hidden notification degradation (bookings still succeed, but it adds latency/503s downstream):
```
curl -X POST localhost:8004/admin/degrade -H "Content-Type: application/json" \
  -d '{"delay_seconds":3,"failure_rate":0.3}'
```
(or set `NOTIFICATION_DELAY_SECONDS` / `NOTIFICATION_FAILURE_RATE` in `.env`.)

## Tests

```
pip install -r services/booking-service/requirements.txt   # repeat per service as needed
pytest
python scripts/e2e_booking_flow.py     # needs the stack running
```

## Working rules
- Branch from `main`, open a pull request into `main`.
- Never commit `.env` (all passwords here are fake and local only).

See [`ACKNOWLEDGMENTS.md`](ACKNOWLEDGMENTS.md).
