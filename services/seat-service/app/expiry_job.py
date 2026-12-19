"""BR2 background job: every EXPIRY_INTERVAL_SECONDS, release holds whose time has passed.

The sweep is one UPDATE that only matches expired HELD rows (db.expire_holds), so it never
touches a SOLD seat and running it twice, or in several worker processes at once, is harmless.
"""
import asyncio
import logging

from . import config, rules
from .telemetry import get_tracer, record_span_error

log = logging.getLogger("seat-service")
tracer = get_tracer("seat-service.expiry_job")


async def run_forever() -> None:
    while True:
        try:
            # the DB call blocks, so run it in a worker thread and keep the event loop free
            expired = (await asyncio.to_thread(rules.expire_holds))["expiredCount"]
            if expired:
                log.info("expiry job released %s expired hold(s)", expired)
        except Exception as exc:  # a DB outage must not kill the job; try again next round
            with tracer.start_as_current_span("seat.expiry_job.error") as span:
                record_span_error(exc, error_code="EXPIRY_JOB_FAILED", span=span)
            log.exception("expiry job failed; retrying in %ss", config.EXPIRY_INTERVAL_SECONDS)
        await asyncio.sleep(config.EXPIRY_INTERVAL_SECONDS)
