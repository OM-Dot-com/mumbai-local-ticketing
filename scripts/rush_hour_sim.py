"""Mumbai Local rush-hour traffic simulator for Track 3."""
import argparse
import asyncio
import random
import time
import uuid
from collections import Counter

import httpx

parser = argparse.ArgumentParser(description="Mumbai Local booking traffic simulator")
parser.add_argument("--mode", choices=["steady", "rush", "chaos"], default="steady")
parser.add_argument("--rps", type=float, default=2, help="Booking attempts per second")
parser.add_argument("--duration", type=int, default=60, help="Run duration in seconds")
parser.add_argument("--booking", default="http://localhost:8001")
parser.add_argument("--hold-seconds", type=int, default=30)
args = parser.parse_args()

BASE = args.booking.rstrip("/")
BOOKINGS = f"{BASE}/api/v1/bookings"
RUN_ID = uuid.uuid4().hex[:8]

EVENTS = {
    1: [f"W{i:03d}" for i in range(1, 301)],
    2: [f"C{i:03d}" for i in range(1, 301)],
    3: [f"H{i:03d}" for i in range(1, 301)],
}

stats = Counter()
lock = asyncio.Lock()


def log(message):
    print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)


async def record(key):
    async with lock:
        stats[key] += 1


async def create_booking(client, event, seat, label):
    headers = {"X-Correlation-Id": f"rush-{RUN_ID}-{label}"}
    payload = {
        "eventId": event,
        "seats": [seat],
        "customerEmail": f"{label}@example.com",
    }
    try:
        response = await client.post(BOOKINGS, headers=headers, json=payload)
        await record(f"create_{response.status_code}")
        try:
            data = response.json()
        except ValueError:
            data = {}
        return response, data
    except httpx.HTTPError as exc:
        await record("network_error")
        log(f"Create request failed: {type(exc).__name__}")
        return None, {}


async def pay_booking(client, booking_id, key, label):
    headers = {
        "X-Correlation-Id": f"rush-{RUN_ID}-{label}",
        "Idempotency-Key": key,
    }
    try:
        response = await client.post(f"{BOOKINGS}/{booking_id}/pay", headers=headers)
        await record(f"pay_{response.status_code}")
        if response.status_code == 409:
            try:
                msg = response.json().get("message", "")
                if "must be refunded" in msg:
                    await record("refund_required")
            except ValueError:
                pass
        return response
    except httpx.HTTPError as exc:
        await record("network_error")
        log(f"Payment request failed: {type(exc).__name__}")
        return None


async def normal_flow(client, index, event, seat):
    label = f"{RUN_ID}-{index}"
    response, data = await create_booking(client, event, seat, label)
    if response is None or response.status_code != 201:
        return

    booking_id = data.get("bookingId")
    if not booking_id:
        await record("invalid_booking_response")
        return

    key = f"rush-{RUN_ID}-{index}"
    payment = await pay_booking(client, booking_id, key, label)
    if payment is not None and payment.status_code == 200:
        await record("completed_flow")


async def contention_flow(client, index):
    # Hot commuter seats trigger 409 SEAT_UNAVAILABLE contention races.
    event = random.choice(list(EVENTS))
    seat = random.choice(EVENTS[event][:12])
    await create_booking(client, event, seat, f"race-{RUN_ID}-{index}")


async def duplicate_flow(client, index):
    # Simulate commuter "second tap" cases: concurrent conflict (409), idempotent replay (200),
    # and reusing an Idempotency-Key across a different booking (422 IDEMPOTENCY_KEY_REUSED).
    event = random.choice(list(EVENTS))
    seat_a = random.choice(EVENTS[event])
    label = f"dup-{RUN_ID}-{index}"

    r1, d1 = await create_booking(client, event, seat_a, label)
    if r1 is None or r1.status_code != 201 or not d1.get("bookingId"):
        return

    b1 = d1["bookingId"]
    key = f"dup-key-{RUN_ID}-{index}"

    # Concurrent double-tap with distinct/same keys produces 409 conflict + 200 success.
    await asyncio.gather(
        pay_booking(client, b1, key, f"{label}-tap1"),
        pay_booking(client, b1, f"{key}-alt", f"{label}-tap2"),
    )
    # Sequential retry with same key on same booking triggers idempotent 200 replay.
    await pay_booking(client, b1, key, f"{label}-replay")

    # Periodically reuse the same key on a second booking to emit 422 IDEMPOTENCY_KEY_REUSED.
    if index % 2 == 0:
        seat_b = random.choice(EVENTS[event])
        r2, d2 = await create_booking(client, event, seat_b, f"{label}-second")
        if r2 is not None and r2.status_code == 201 and d2.get("bookingId"):
            await pay_booking(client, d2["bookingId"], key, f"{label}-reuse422")

    await record("duplicate_retry_burst")


async def expired_flow(client, index):
    event = random.choice(list(EVENTS))
    seat = random.choice(EVENTS[event])
    label = f"expiry-{RUN_ID}-{index}"

    response, data = await create_booking(client, event, seat, label)
    if response is None or response.status_code != 201 or not data.get("bookingId"):
        return

    await asyncio.sleep(args.hold_seconds + 2)
    await pay_booking(client, data["bookingId"], f"expired-pay-{RUN_ID}-{index}", label)
    await record("expired_hold_attempt")


async def limbo_flow(client, index):
    # Enter /pay right before hold expiry so slow/limbo gateway approvals expire mid-flight
    # and hit booking_flow's REFUND_REQUIRED path ("paid but seats released").
    event = random.choice(list(EVENTS))
    seat = random.choice(EVENTS[event])
    label = f"limbo-{RUN_ID}-{index}"

    response, data = await create_booking(client, event, seat, label)
    if response is None or response.status_code != 201 or not data.get("bookingId"):
        return

    wait_before_pay = max(1.0, args.hold_seconds - 1.5)
    await asyncio.sleep(wait_before_pay)
    await pay_booking(client, data["bookingId"], f"limbo-pay-{RUN_ID}-{index}", label)
    await record("limbo_boundary_attempt")


async def run_simulation():
    if args.mode == "steady":
        interval = 1 / max(args.rps, 0.1)
        contention_rate = 0
        duplicate_rate = 0
        expiry_rate = 0
        limbo_rate = 0
    elif args.mode == "rush":
        interval = 1 / max(args.rps, 0.1)
        contention_rate = 0.25
        duplicate_rate = 0.10
        expiry_rate = 0.05
        limbo_rate = 0.05
    else:
        interval = 1 / max(args.rps, 0.1)
        contention_rate = 0.30
        duplicate_rate = 0.20
        expiry_rate = 0.10
        limbo_rate = 0.15

    log(f"Starting {args.mode.upper()} simulation")
    log(f"Target: {args.rps} booking attempts/sec for {args.duration}s (hold={args.hold_seconds}s)")

    timeout = httpx.Timeout(20.0)
    limits = httpx.Limits(max_connections=100, max_keepalive_connections=30)

    async with httpx.AsyncClient(timeout=timeout, limits=limits) as client:
        try:
            health = await client.get(f"{BASE}/health")
            log(f"Booking health: HTTP {health.status_code} {health.text}")
        except httpx.HTTPError as exc:
            log(f"Booking service is unreachable: {exc}")
            return

        tasks = set()
        start = time.monotonic()
        index = 0

        while time.monotonic() - start < args.duration:
            index += 1
            event = random.choice(list(EVENTS))
            seat = random.choice(EVENTS[event])

            roll = random.random()
            if roll < limbo_rate:
                task = asyncio.create_task(limbo_flow(client, index))
            elif roll < limbo_rate + expiry_rate:
                task = asyncio.create_task(expired_flow(client, index))
            elif roll < limbo_rate + expiry_rate + duplicate_rate:
                task = asyncio.create_task(duplicate_flow(client, index))
            elif roll < limbo_rate + expiry_rate + duplicate_rate + contention_rate:
                task = asyncio.create_task(contention_flow(client, index))
            else:
                task = asyncio.create_task(normal_flow(client, index, event, seat))

            tasks.add(task)
            task.add_done_callback(tasks.discard)
            await asyncio.sleep(interval)

        log("Traffic generation finished. Waiting for active requests...")
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    log("========== SIMULATION SUMMARY ==========")
    for key, value in sorted(stats.items()):
        log(f"{key}: {value}")
    log("========================================")


if __name__ == "__main__":
    asyncio.run(run_simulation())
