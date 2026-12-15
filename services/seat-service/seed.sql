-- Base Mumbai Local seed data (ANSI SQL, compatible with both SQLite tests and MySQL).
-- Applied on startup after schema.sql. INSERT IGNORE preserves existing bookings/seats on restart.
-- In MySQL deployments, seed_corridors.sql additionally creates Events 2-3 and W001..W300, C001..C300, H001..H300.

INSERT IGNORE INTO events (id, name, starts_at) VALUES
    (1, 'Western Line: Churchgate - Virar', '2026-12-19 08:00:00');

-- Retain Event 1 A1-B5 seats for unit tests and quick baseline checks.
INSERT IGNORE INTO seats (event_id, seat_no, status) VALUES
    (1, 'A1', 'AVAILABLE'), (1, 'A2', 'AVAILABLE'),
    (1, 'A3', 'AVAILABLE'), (1, 'A4', 'AVAILABLE'),
    (1, 'A5', 'AVAILABLE'), (1, 'B1', 'AVAILABLE'),
    (1, 'B2', 'AVAILABLE'), (1, 'B3', 'AVAILABLE'),
    (1, 'B4', 'AVAILABLE'), (1, 'B5', 'AVAILABLE');
