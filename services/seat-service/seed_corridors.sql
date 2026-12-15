-- MySQL corridor inventory seed: adds Central/Harbour events and 300 ticket slots per corridor (900 slots total).
-- Applied after seed.sql on non-SQLite databases so unit tests preserve exact Event 1 SQLite fixtures.

INSERT IGNORE INTO events (id, name, starts_at) VALUES
    (2, 'Central Line: CSMT - Kalyan', '2026-12-19 08:00:00'),
    (3, 'Harbour Line: CSMT - Panvel', '2026-12-19 08:00:00');

INSERT IGNORE INTO seats (event_id, seat_no, status)
WITH RECURSIVE numbers AS (
    SELECT 1 AS n
    UNION ALL
    SELECT n + 1 FROM numbers WHERE n < 300
),
corridors AS (
    SELECT 1 AS event_id, 'W' AS prefix
    UNION ALL
    SELECT 2, 'C'
    UNION ALL
    SELECT 3, 'H'
)
SELECT
    corridors.event_id,
    CONCAT(corridors.prefix, LPAD(numbers.n, 3, '0')),
    'AVAILABLE'
FROM corridors
CROSS JOIN numbers;
