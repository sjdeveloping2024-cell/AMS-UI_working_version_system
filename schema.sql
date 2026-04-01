-- ============================================================
--  A.M.S-UI — Attendance Monitoring System for Phinma-UI
--  MySQL Schema v2 — Separate admins table + QR auth gate
--  Compatible with MySQL 8.0+
-- ============================================================

CREATE DATABASE IF NOT EXISTS ams_ui
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE ams_ui;

-- ─────────────────────────────────────────────────────────────
--  TABLE: students  (regular students only)
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS students (
    student_id    VARCHAR(15)  NOT NULL PRIMARY KEY COMMENT 'Format: 00-0000-000000',
    full_name     VARCHAR(120) NOT NULL,
    section       VARCHAR(30)  NOT NULL,
    course        VARCHAR(30)  NOT NULL,
    registered_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT chk_student_id_format
        CHECK (student_id REGEXP '^[0-9]{2}-[0-9]{4}-[0-9]{6}$')
) ENGINE=InnoDB;

-- ─────────────────────────────────────────────────────────────
--  TABLE: admins  (professors / system admins — separate table)
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS admins (
    admin_id      VARCHAR(15)  NOT NULL PRIMARY KEY COMMENT 'Format: 00-0000-000000',
    full_name     VARCHAR(120) NOT NULL,
    department    VARCHAR(60)  NOT NULL DEFAULT 'General',
    registered_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT chk_admin_id_format
        CHECK (admin_id REGEXP '^[0-9]{2}-[0-9]{4}-[0-9]{6}$')
) ENGINE=InnoDB;

-- ─────────────────────────────────────────────────────────────
--  TABLE: admin_qr_sessions
--  One row per pending QR challenge. Generated fresh each login.
--  Expires after 5 minutes if unused.
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS admin_qr_sessions (
    id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    admin_id    VARCHAR(15)     NOT NULL,
    token       VARCHAR(64)     NOT NULL UNIQUE COMMENT 'Random password encoded in QR',
    verified    TINYINT(1)      NOT NULL DEFAULT 0,
    created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at  DATETIME        NOT NULL,
    CONSTRAINT fk_qrs_admin FOREIGN KEY (admin_id) REFERENCES admins(admin_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─────────────────────────────────────────────────────────────
--  TABLE: rooms
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS rooms (
    id    VARCHAR(30)  NOT NULL PRIMARY KEY,
    title VARCHAR(60)  NOT NULL,
    meta  VARCHAR(120) NOT NULL
) ENGINE=InnoDB;

-- ─────────────────────────────────────────────────────────────
--  TABLE: room_attendance
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS room_attendance (
    id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    room_id    VARCHAR(30)     NOT NULL,
    student_id VARCHAR(15)     NOT NULL,
    joined_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_room_student (room_id, student_id),
    CONSTRAINT fk_ra_room    FOREIGN KEY (room_id)    REFERENCES rooms(id)    ON DELETE CASCADE,
    CONSTRAINT fk_ra_student FOREIGN KEY (student_id) REFERENCES students(student_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─────────────────────────────────────────────────────────────
--  TABLE: admin_room_presence
--  Tracks which room an admin is currently in (separate from students)
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS admin_room_presence (
    admin_id  VARCHAR(15) NOT NULL PRIMARY KEY,
    room_id   VARCHAR(30) NOT NULL,
    joined_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_arp_admin FOREIGN KEY (admin_id) REFERENCES admins(admin_id) ON DELETE CASCADE,
    CONSTRAINT fk_arp_room  FOREIGN KEY (room_id)  REFERENCES rooms(id)        ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─────────────────────────────────────────────────────────────
--  TABLE: room_locks
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS room_locks (
    room_id    VARCHAR(30) NOT NULL PRIMARY KEY,
    owner_id   VARCHAR(15) NOT NULL COMMENT 'admin_id who set the lock',
    lock_at    DATETIME    NOT NULL,
    created_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_rl_room  FOREIGN KEY (room_id)  REFERENCES rooms(id)    ON DELETE CASCADE,
    CONSTRAINT fk_rl_owner FOREIGN KEY (owner_id) REFERENCES admins(admin_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─────────────────────────────────────────────────────────────
--  TABLE: attendance_exports
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS attendance_exports (
    id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    room_id       VARCHAR(30)     NOT NULL,
    exported_by   VARCHAR(15)     NOT NULL COMMENT 'admin_id',
    student_count INT             NOT NULL DEFAULT 0,
    exported_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_ae_room  FOREIGN KEY (room_id)     REFERENCES rooms(id)         ON DELETE CASCADE,
    CONSTRAINT fk_ae_admin FOREIGN KEY (exported_by) REFERENCES admins(admin_id)  ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─────────────────────────────────────────────────────────────
--  SEED: Rooms
-- ─────────────────────────────────────────────────────────────
INSERT INTO rooms (id, title, meta) VALUES
    ('ml-301',  'ML 301',      'CL Building, 3rd Floor'),
    ('cl-001',  'CL 001',      'CL Building, 2nd Floor'),
    ('cl-003',  'CL 003',      'CL Building, 3rd Floor'),
    ('el-409',  'EL 409',      'EL Building, 3rd Floor'),
    ('cl-005',  'CL 005',      'CL Building, 3rd Floor'),
    ('ab-302',  'AB 302',      'AB Building, 3rd Floor'),
    ('GYM',     'GYM/P-VILLA', 'Top Building, 3rd Floor / Punta Villa'),
    ('ab-303',  'AB 303',      'AB Building, 3rd Floor'),
    ('exe-404', 'EXE 404',     'Test Room, Not Available Yet')
ON DUPLICATE KEY UPDATE title=VALUES(title), meta=VALUES(meta);

-- ─────────────────────────────────────────────────────────────
--  SEED: Admins (moved from students table)
-- ─────────────────────────────────────────────────────────────
INSERT INTO admins (admin_id, full_name, department) VALUES
    ('04-2425-000626', 'James Darrell D. Saquilon', 'BSIT'),
    ('04-2425-000689', 'Ken Lester C. Sitjar',       'BSIT'),
    ('04-2425-000617', 'Shanice Gabanes',             'BSIT'),
    ('04-2425-045794', 'Hanna Jean C. Calawigan',    'BSIT'),
    ('04-2425-030285', 'Demo Admin 5',               'BSIT'),
    ('11-1111-111111', 'Zesty Kein Mondia',          'BSIT'),
    ('22-2222-222222', 'Fritz Neyra Tanangonan',     'BSIT'),
    ('33-3333-333333', 'Frank Michael Gamino',       'BSIT'),
    ('44-4444-444444', 'Chrischel Joy Lorenzo',      'BSIT'),
    ('55-5555-555555', 'Art Jayson L. Osuyos',       'BSIT'),
    ('66-6666-666666', 'Leah Antonette Piodena',     'BSIT'),
    ('77-7777-777777', 'Rey Ann Burgos',             'BSIT'),
    ('88-8888-888888', 'Janine Marie Mae Peña',      'BSIT'),
    ('99-9999-999999', 'Melene Akil',                'BSIT')
ON DUPLICATE KEY UPDATE full_name=VALUES(full_name);

-- ─────────────────────────────────────────────────────────────
--  INDEXES
-- ─────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_ra_room_id    ON room_attendance(room_id);
CREATE INDEX IF NOT EXISTS idx_ra_student_id ON room_attendance(student_id);
CREATE INDEX IF NOT EXISTS idx_exports_room  ON attendance_exports(room_id);
CREATE INDEX IF NOT EXISTS idx_qrs_admin     ON admin_qr_sessions(admin_id);
CREATE INDEX IF NOT EXISTS idx_qrs_token     ON admin_qr_sessions(token);

-- ─────────────────────────────────────────────────────────────
--  VIEWS
-- ─────────────────────────────────────────────────────────────
CREATE OR REPLACE VIEW v_room_counts AS
    SELECT r.id, r.title, r.meta,
           COUNT(ra.student_id) AS student_count
    FROM rooms r
    LEFT JOIN room_attendance ra ON ra.room_id = r.id
    GROUP BY r.id, r.title, r.meta;

CREATE OR REPLACE VIEW v_room_students AS
    SELECT ra.room_id,
           s.student_id,
           s.full_name,
           s.section,
           s.course,
           ra.joined_at
    FROM room_attendance ra
    JOIN students s ON s.student_id = ra.student_id
    ORDER BY s.full_name ASC;