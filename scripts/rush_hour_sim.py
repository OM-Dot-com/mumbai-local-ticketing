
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
    1: [f"W{i:03d}" for i in range(1, 101)],
    2: [f"C{i:03d}" for i in range(1, 101)],
    3: [f"H{i:03d}" for i in range(1, 101)],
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
        response = await client.post(
            f"{BOOKINGS}/{booking_id}/pay", headers=headers
        )
        await record(f"pay_{response.status_code}")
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
    # Many customers attempt the same seat simultaneously.
    event = random.choice(list(EVENTS))
    seat = random.choice(EVENTS[event][:10])
    await create_booking(client, event, seat, f"race-{RUN_ID}-{index}")


async def duplicate_flow(client, index):
    event = random.choice(list(EVENTS))
    seat = random.choice(EVENTS[event])
    label = f"duplicate-{RUN_ID}-{index}"

    response, data = await create_booking(client, event, seat, label)
    if response is None or response.status_code != 201:
        return

    booking_id = data.get("bookingId")
    if not booking_id:
        return

    # Repeat the same payment with the same idempotency key.
    key = f"duplicate-pay-{RUN_ID}-{index}"
    await pay_booking(client, booking_id, key, label)
    await pay_booking(client, booking_id, key, label + "-retry")
    await record("duplicate_retry_burst")


async def expired_flow(client, index):
    event = random.choice(list(EVENTS))
    seat = random.choice(EVENTS[event])
    label = f"expiry-{RUN_ID}-{index}"

    response, data = await create_booking(client, event, seat, label)
    if response is None or response.status_code != 201:
        return

    booking_id = data.get("bookingId")
    if not booking_id:
        return

    # Wait beyond the configured hold duration, then attempt payment.
    await asyncio.sleep(args.hold_seconds + 2)
    await pay_booking(
        client, booking_id, f"expired-pay-{RUN_ID}-{index}", label
    )
    await record("expired_hold_attempt")


async def run_simulation():
    if args.mode == "steady":
        interval = 1 / max(args.rps, 0.1)
        contention_rate = 0
        duplicate_rate = 0
        expiry_rate = 0
    elif args.mode == "rush":
        interval = 1 / max(args.rps, 0.1)
        contention_rate = 0.25
        duplicate_rate = 0.05
        expiry_rate = 0
    else:
        interval = 1 / max(args.rps, 0.1)
        contention_rate = 0.35
        duplicate_rate = 0.20
        expiry_rate = 0.10

    log(f"Starting {args.mode.upper()} simulation")
    log(f"Target: {args.rps} booking attempts/sec for {args.duration}s")

    timeout = httpx.Timeout(20.0)
    limits = httpx.Limits(max_connections=100, max_keepalive_connections=30)

    async with httpx.AsyncClient(timeout=timeout, limits=limits) as client:
        # Verify the Booking service is reachable.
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
            if roll < expiry_rate:
                task = asyncio.create_task(expired_flow(client, index))
            elif roll < expiry_rate + duplicate_rate:
                task = asyncio.create_task(duplicate_flow(client, index))
            elif roll < expiry_rate + duplicate_rate + contention_rate:
                task = asyncio.create_task(contention_flow(client, index))
            else:
                task = asyncio.create_task(
                    normal_flow(client, index, event, seat)
                )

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