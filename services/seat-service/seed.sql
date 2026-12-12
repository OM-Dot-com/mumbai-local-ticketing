
-- Mumbai Local seed data
-- Applied after schema.sql.
-- INSERT IGNORE preserves existing bookings/seats on restart.
-- Event 1 retains legacy A1-A5 and B1-B5 for existing tests.

INSERT IGNORE INTO events (id, name, starts_at) VALUES
    (1, 'Western Line: Churchgate - Virar', '2026-12-13 08:00:00'),
    (2, 'Central Line: CSMT - Kalyan',       '2026-12-13 08:00:00'),
    (3, 'Harbour Line: CSMT - Panvel',       '2026-12-13 08:00:00');

-- Preserve legacy seat IDs used by existing tests.
INSERT IGNORE INTO seats (event_id, seat_no, status) VALUES
    (1, 'A1', 'AVAILABLE'), (1, 'A2', 'AVAILABLE'),
    (1, 'A3', 'AVAILABLE'), (1, 'A4', 'AVAILABLE'),
    (1, 'A5', 'AVAILABLE'), (1, 'B1', 'AVAILABLE'),
    (1, 'B2', 'AVAILABLE'), (1, 'B3', 'AVAILABLE'),
    (1, 'B4', 'AVAILABLE'), (1, 'B5', 'AVAILABLE');

-- Generate 100 numbered ticket slots for each corridor.
INSERT IGNORE INTO seats (event_id, seat_no, status)
WITH RECURSIVE numbers AS (
    SELECT 1 AS n
    UNION ALL
    SELECT n + 1 FROM numbers WHERE n < 100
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