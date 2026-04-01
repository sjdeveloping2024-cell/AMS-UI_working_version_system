"""
A.M.S-UI — Attendance Monitoring System for Phinma-UI
Flask + Flask-SocketIO Backend  v2  (separate admins table + QR gate)

pip install flask flask-socketio flask-cors mysql-connector-python python-dotenv qrcode pillow
"""

import os, re, secrets, base64, threading, datetime as dt
from datetime import datetime
from functools import wraps
from io import BytesIO

import qrcode
from flask import Flask, request, jsonify, session
from flask_socketio import SocketIO, join_room, leave_room, emit
from flask_cors import CORS
from dotenv import load_dotenv
from mysql.connector import pooling

load_dotenv()

# ─── App setup ────────────────────────────────────────────────
app = Flask(__name__, static_folder="static", static_url_path="")
app.secret_key = os.getenv("SECRET_KEY", "ams-ui-super-secret-change-in-prod")
app.config["SESSION_COOKIE_SAMESITE"]    = "Lax"
app.config["SESSION_COOKIE_HTTPONLY"]    = True
app.config["PERMANENT_SESSION_LIFETIME"] = dt.timedelta(days=1)

CORS(app, supports_credentials=True,
     origins=os.getenv("ALLOWED_ORIGINS", "http://localhost:5000").split(","))

socketio = SocketIO(app, cors_allowed_origins="*", async_mode="threading",
                    logger=False, engineio_logger=False)

# ─── DB pool ──────────────────────────────────────────────────
DB_CONFIG = {
    "host":     os.getenv("DB_HOST", "localhost"),
    "port":     int(os.getenv("DB_PORT", 3306)),
    "user":     os.getenv("DB_USER", "root"),
    "password": os.getenv("DB_PASSWORD", "saquilon"),
    "database": os.getenv("DB_NAME", "ams_ui"),
    "charset":  "utf8mb4",
}
try:
    connection_pool = pooling.MySQLConnectionPool(pool_name="ams_pool", pool_size=10, **DB_CONFIG)
    print("✅ DB connection pool created.")
except Exception as e:
    print(f"❌ DB pool error: {e}")
    connection_pool = None


def get_db():
    if connection_pool is None:
        raise RuntimeError("Database not available.")
    return connection_pool.get_connection()


def query(sql, params=(), fetchone=False, commit=False):
    conn = get_db()
    cur  = conn.cursor(dictionary=True)
    try:
        cur.execute(sql, params)
        if commit:
            conn.commit()
            return cur.rowcount
        return cur.fetchone() if fetchone else cur.fetchall()
    finally:
        cur.close()
        conn.close()


# ─── Validation ───────────────────────────────────────────────
ID_RE = re.compile(r"^\d{2}-\d{4}-\d{6}$")

def valid_id(v): return bool(ID_RE.match((v or "").strip()))


# ─── Auth decorators ──────────────────────────────────────────
def login_required(f):
    @wraps(f)
    def d(*a, **kw):
        if "user_id" not in session:
            return jsonify({"error": "Not logged in"}), 401
        return f(*a, **kw)
    return d


def admin_required(f):
    @wraps(f)
    def d(*a, **kw):
        if "user_id" not in session:
            return jsonify({"error": "Not logged in"}), 401
        if not session.get("is_admin"):
            return jsonify({"error": "Admin only"}), 403
        if not session.get("qr_verified"):
            return jsonify({"error": "QR verification required"}), 403
        return f(*a, **kw)
    return d


# ─── QR helpers ───────────────────────────────────────────────
QR_TTL_MINUTES = 5


def _make_qr_png(data: str) -> str:
    """Return base64-encoded PNG of a QR code."""
    img = qrcode.make(data)
    buf = BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


def create_qr_session(admin_id: str) -> dict:
    """Generate a new QR token, store it, return {token, qr_b64, expires_at}."""
    # Expire any previous unused tokens for this admin
    query("DELETE FROM admin_qr_sessions WHERE admin_id=%s AND verified=0",
          (admin_id,), commit=True)

    token      = secrets.token_urlsafe(32)
    expires_at = datetime.now() + dt.timedelta(minutes=QR_TTL_MINUTES)

    query("""
        INSERT INTO admin_qr_sessions (admin_id, token, verified, expires_at)
        VALUES (%s, %s, 0, %s)
    """, (admin_id, token, expires_at), commit=True)

    qr_b64 = _make_qr_png(token)
    return {"token": token, "qr_b64": qr_b64, "expires_at": expires_at.isoformat()}


# ─── Room timer state ─────────────────────────────────────────
room_timers: dict = {}
timer_lock = threading.Lock()


def _lock_room_callback(room_id: str):
    socketio.emit("room_locked", {"room_id": room_id}, to=room_id)
    try:
        query("UPDATE room_locks SET lock_at=NOW() WHERE room_id=%s", (room_id,), commit=True)
    except Exception:
        pass


def set_room_timer(room_id, owner_id, duration_minutes):
    with timer_lock:
        ex = room_timers.get(room_id)
        if ex and ex.get("timer"):
            ex["timer"].cancel()
        lock_at = datetime.now() + dt.timedelta(minutes=duration_minutes)
        t = threading.Timer(duration_minutes * 60, _lock_room_callback, args=(room_id,))
        t.daemon = True
        t.start()
        room_timers[room_id] = {"owner_id": owner_id, "lock_at": lock_at, "timer": t}
    query("""INSERT INTO room_locks (room_id, owner_id, lock_at)
             VALUES (%s,%s,%s) ON DUPLICATE KEY UPDATE owner_id=%s, lock_at=%s""",
          (room_id, owner_id, lock_at, owner_id, lock_at), commit=True)


def clear_room_timer(room_id):
    with timer_lock:
        e = room_timers.pop(room_id, None)
        if e and e.get("timer"):
            e["timer"].cancel()
    query("DELETE FROM room_locks WHERE room_id=%s", (room_id,), commit=True)


def get_room_lock_info(room_id):
    with timer_lock:
        e = room_timers.get(room_id)
        if e:
            return {"owner_id": e["owner_id"], "lock_at": e["lock_at"].isoformat(),
                    "locked": datetime.now() >= e["lock_at"]}
    row = query("SELECT * FROM room_locks WHERE room_id=%s", (room_id,), fetchone=True)
    if row:
        return {"owner_id": row["owner_id"], "lock_at": row["lock_at"].isoformat(),
                "locked": datetime.now() >= row["lock_at"]}
    return None


# ═══════════════════════════════════════════════════════════════
#  REST ROUTES
# ═══════════════════════════════════════════════════════════════

@app.route("/")
def index():
    return app.send_static_file("index.html")


# ─── Auth ─────────────────────────────────────────────────────

@app.route("/api/login", methods=["POST"])
def api_login():
    data = request.get_json(silent=True) or {}
    uid  = (data.get("student_id") or "").strip()

    if not valid_id(uid):
        return jsonify({"error": "invalid format"}), 400

    # Check admins table first
    admin = query("SELECT * FROM admins WHERE admin_id=%s", (uid,), fetchone=True)
    if admin:
        session.permanent = True
        session["user_id"]     = admin["admin_id"]
        session["is_admin"]    = True
        session["qr_verified"] = False   # ← must pass QR gate before full access
        qr_info = create_qr_session(admin["admin_id"])
        return jsonify({
            "role": "admin",
            "admin": {
                "admin_id":   admin["admin_id"],
                "full_name":  admin["full_name"],
                "department": admin["department"],
            },
            "qr_b64":     qr_info["qr_b64"],
            "expires_at": qr_info["expires_at"],
        })

    # Check students table
    student = query("SELECT * FROM students WHERE student_id=%s", (uid,), fetchone=True)
    if not student:
        return jsonify({"error": "ID not found — please register first"}), 404

    session.permanent  = True
    session["user_id"]  = student["student_id"]
    session["is_admin"] = False
    session["qr_verified"] = False

    return jsonify({
        "role": "student",
        "student": {
            "student_id": student["student_id"],
            "full_name":  student["full_name"],
            "section":    student["section"],
            "course":     student["course"],
        }
    })


@app.route("/api/admin/verify-qr", methods=["POST"])
def api_verify_qr():
    """Admin submits the token they scanned from the QR code."""
    if "user_id" not in session or not session.get("is_admin"):
        return jsonify({"error": "Not logged in as admin"}), 401

    data  = request.get_json(silent=True) or {}
    token = (data.get("token") or "").strip()

    row = query("""
        SELECT * FROM admin_qr_sessions
        WHERE token=%s AND admin_id=%s AND verified=0
    """, (token, session["user_id"]), fetchone=True)

    if not row:
        return jsonify({"error": "Invalid or expired QR code"}), 400

    if datetime.now() > row["expires_at"]:
        return jsonify({"error": "QR code has expired — please log in again"}), 400

    # Mark verified
    query("UPDATE admin_qr_sessions SET verified=1 WHERE token=%s", (token,), commit=True)
    session["qr_verified"] = True

    admin = query("SELECT * FROM admins WHERE admin_id=%s",
                  (session["user_id"],), fetchone=True)
    return jsonify({
        "ok": True,
        "admin": {
            "admin_id":   admin["admin_id"],
            "full_name":  admin["full_name"],
            "department": admin["department"],
        }
    })


@app.route("/api/logout", methods=["POST"])
@login_required
def api_logout():
    uid      = session["user_id"]
    is_admin = session.get("is_admin")

    if is_admin:
        row = query("SELECT room_id FROM admin_room_presence WHERE admin_id=%s",
                    (uid,), fetchone=True)
        if row:
            _admin_leave_room(uid, row["room_id"])
    else:
        row = query("SELECT room_id FROM room_attendance WHERE student_id=%s",
                    (uid,), fetchone=True)
        if row:
            _student_leave_room(uid, row["room_id"])

    session.clear()
    return jsonify({"ok": True})


@app.route("/api/me", methods=["GET"])
@login_required
def api_me():
    uid      = session["user_id"]
    is_admin = session.get("is_admin")

    if is_admin:
        admin = query("SELECT * FROM admins WHERE admin_id=%s", (uid,), fetchone=True)
        if not admin:
            session.clear()
            return jsonify({"error": "Not found"}), 404
        return jsonify({
            "role":        "admin",
            "admin_id":    admin["admin_id"],
            "full_name":   admin["full_name"],
            "department":  admin["department"],
            "qr_verified": bool(session.get("qr_verified")),
        })

    student = query("SELECT * FROM students WHERE student_id=%s", (uid,), fetchone=True)
    if not student:
        session.clear()
        return jsonify({"error": "Not found"}), 404
    return jsonify({
        "role":       "student",
        "student_id": student["student_id"],
        "full_name":  student["full_name"],
        "section":    student["section"],
        "course":     student["course"],
    })


# ─── Register (students only) ─────────────────────────────────

@app.route("/api/register", methods=["POST"])
def api_register():
    data       = request.get_json(silent=True) or {}
    full_name  = (data.get("full_name") or "").strip()
    student_id = (data.get("student_id") or "").strip()
    section    = (data.get("section") or "").strip()
    course     = (data.get("course") or "").strip()

    if not all([full_name, student_id, section, course]):
        return jsonify({"error": "All fields are required"}), 400
    if not valid_id(student_id):
        return jsonify({"error": "Invalid student ID format"}), 400

    # Block if it's an admin ID
    if query("SELECT admin_id FROM admins WHERE admin_id=%s", (student_id,), fetchone=True):
        return jsonify({"error": "This ID belongs to an admin account"}), 409

    if query("SELECT student_id FROM students WHERE student_id=%s", (student_id,), fetchone=True):
        return jsonify({"error": "This student ID is already registered"}), 409

    query("""INSERT INTO students (student_id, full_name, section, course)
             VALUES (%s,%s,%s,%s)""", (student_id, full_name, section, course), commit=True)
    return jsonify({"ok": True, "student_id": student_id}), 201


# ─── Student settings ─────────────────────────────────────────

@app.route("/api/student/<string:sid>", methods=["PUT"])
@login_required
def api_update_student(sid):
    if session["user_id"] != sid or session.get("is_admin"):
        return jsonify({"error": "Forbidden"}), 403

    data      = request.get_json(silent=True) or {}
    full_name = (data.get("full_name") or "").strip()
    new_sid   = (data.get("student_id") or "").strip()
    section   = (data.get("section") or "").strip()
    course    = (data.get("course") or "").strip()

    if not all([full_name, new_sid, section, course]):
        return jsonify({"error": "All fields required"}), 400
    if not valid_id(new_sid):
        return jsonify({"error": "Invalid student ID format"}), 400

    if new_sid != sid:
        if query("SELECT student_id FROM students WHERE student_id=%s", (new_sid,), fetchone=True):
            return jsonify({"error": "Another record already uses this ID"}), 409

    query("""UPDATE students SET student_id=%s, full_name=%s, section=%s, course=%s
             WHERE student_id=%s""", (new_sid, full_name, section, course, sid), commit=True)
    session["user_id"] = new_sid
    return jsonify({"student_id": new_sid, "full_name": full_name,
                    "section": section, "course": course, "role": "student"})


# ─── Rooms ────────────────────────────────────────────────────

@app.route("/api/rooms", methods=["GET"])
@login_required
def api_rooms():
    rows = query("""
        SELECT r.id, r.title, r.meta,
               COUNT(ra.student_id) AS student_count,
               rl.owner_id AS lock_owner, rl.lock_at
        FROM rooms r
        LEFT JOIN room_attendance ra ON ra.room_id = r.id
        LEFT JOIN room_locks rl      ON rl.room_id = r.id
        GROUP BY r.id, r.title, r.meta, rl.owner_id, rl.lock_at
        ORDER BY r.title
    """)
    now    = datetime.now()
    result = []
    for r in rows:
        lock_info = None
        if r["lock_at"]:
            lock_info = {"owner_id": r["lock_owner"],
                         "lock_at":  r["lock_at"].isoformat(),
                         "locked":   now >= r["lock_at"]}
        result.append({"id": r["id"], "title": r["title"], "meta": r["meta"],
                        "student_count": r["student_count"], "lock": lock_info})
    return jsonify(result)


@app.route("/api/room/<string:room_id>/students", methods=["GET"])
@login_required
def api_room_students(room_id):
    rows = query("""
        SELECT s.student_id, s.full_name, s.section, s.course, ra.joined_at
        FROM room_attendance ra
        JOIN students s ON s.student_id = ra.student_id
        WHERE ra.room_id=%s ORDER BY s.full_name
    """, (room_id,))
    students = [{"student_id": s["student_id"], "full_name": s["full_name"],
                 "section": s["section"], "course": s["course"],
                 "joined_at": s["joined_at"].isoformat()} for s in rows]
    return jsonify({"room_id": room_id, "students": students, "count": len(students)})


# ─── Admin panel endpoints ────────────────────────────────────

@app.route("/api/admin/rooms", methods=["GET"])
@admin_required
def api_admin_list_rooms():
    return api_rooms()


@app.route("/api/admin/rooms", methods=["POST"])
@admin_required
def api_admin_create_room():
    data  = request.get_json(silent=True) or {}
    rid   = (data.get("id") or "").strip().lower().replace(" ", "-")
    title = (data.get("title") or "").strip()
    meta  = (data.get("meta") or "").strip()
    if not all([rid, title, meta]):
        return jsonify({"error": "id, title and meta are required"}), 400
    if query("SELECT id FROM rooms WHERE id=%s", (rid,), fetchone=True):
        return jsonify({"error": "Room ID already exists"}), 409
    query("INSERT INTO rooms (id,title,meta) VALUES (%s,%s,%s)", (rid, title, meta), commit=True)
    return jsonify({"ok": True, "id": rid}), 201


@app.route("/api/admin/rooms/<string:room_id>", methods=["PUT"])
@admin_required
def api_admin_update_room(room_id):
    data  = request.get_json(silent=True) or {}
    title = (data.get("title") or "").strip()
    meta  = (data.get("meta") or "").strip()
    if not all([title, meta]):
        return jsonify({"error": "title and meta required"}), 400
    query("UPDATE rooms SET title=%s, meta=%s WHERE id=%s", (title, meta, room_id), commit=True)
    return jsonify({"ok": True})


@app.route("/api/admin/rooms/<string:room_id>", methods=["DELETE"])
@admin_required
def api_admin_delete_room(room_id):
    query("DELETE FROM rooms WHERE id=%s", (room_id,), commit=True)
    return jsonify({"ok": True})


@app.route("/api/admin/students", methods=["GET"])
@admin_required
def api_admin_list_students():
    rows = query("SELECT student_id, full_name, section, course, registered_at FROM students ORDER BY full_name")
    for r in rows:
        r["registered_at"] = r["registered_at"].isoformat()
    return jsonify(rows)


@app.route("/api/admin/promote/<string:sid>", methods=["POST"])
@admin_required
def api_admin_promote(sid):
    """Move a student to the admins table."""
    s = query("SELECT * FROM students WHERE student_id=%s", (sid,), fetchone=True)
    if not s:
        return jsonify({"error": "Student not found"}), 404
    if query("SELECT admin_id FROM admins WHERE admin_id=%s", (sid,), fetchone=True):
        return jsonify({"error": "Already an admin"}), 409
    query("INSERT INTO admins (admin_id, full_name, department) VALUES (%s,%s,'General')",
          (sid, s["full_name"]), commit=True)
    query("DELETE FROM students WHERE student_id=%s", (sid,), commit=True)
    return jsonify({"ok": True})


@app.route("/api/admin/demote/<string:aid>", methods=["POST"])
@admin_required
def api_admin_demote(aid):
    """Move an admin back to the students table."""
    if aid == session["user_id"]:
        return jsonify({"error": "Cannot demote yourself"}), 400
    a = query("SELECT * FROM admins WHERE admin_id=%s", (aid,), fetchone=True)
    if not a:
        return jsonify({"error": "Admin not found"}), 404
    query("INSERT INTO students (student_id, full_name, section, course) VALUES (%s,%s,'—','—')",
          (aid, a["full_name"]), commit=True)
    query("DELETE FROM admins WHERE admin_id=%s", (aid,), commit=True)
    return jsonify({"ok": True})


@app.route("/api/admin/kick/<string:room_id>/<string:student_id>", methods=["POST"])
@admin_required
def api_admin_kick(room_id, student_id):
    _student_leave_room(student_id, room_id)
    # Emit kicked event to the room so the specific student's client reacts
    socketio.emit("kicked", {"room_id": room_id, "student_id": student_id}, to=room_id)
    return jsonify({"ok": True})


@app.route("/api/admin/broadcast", methods=["POST"])
@admin_required
def api_admin_broadcast():
    data    = request.get_json(silent=True) or {}
    room_id = data.get("room_id", "")
    message = (data.get("message") or "").strip()
    if not message:
        return jsonify({"error": "message required"}), 400
    admin = query("SELECT full_name FROM admins WHERE admin_id=%s",
                  (session["user_id"],), fetchone=True)
    sender = admin["full_name"] if admin else "Admin"
    socketio.emit("broadcast_message", {"from": sender, "message": message},
                  to=room_id if room_id else None)
    return jsonify({"ok": True})


@app.route("/api/admin/admins-list", methods=["GET"])
@admin_required
def api_admin_list_admins():
    rows = query("SELECT admin_id, full_name, department, registered_at FROM admins ORDER BY full_name")
    for r in rows:
        r["registered_at"] = r["registered_at"].isoformat()
    return jsonify(rows)


@app.route("/api/admin/exports", methods=["GET"])
@admin_required
def api_admin_exports():
    rows = query("""
        SELECT ae.id, ae.room_id, r.title AS room_title,
               ae.exported_by, a.full_name AS admin_name,
               ae.student_count, ae.exported_at
        FROM attendance_exports ae
        JOIN rooms r   ON r.id = ae.room_id
        JOIN admins a  ON a.admin_id = ae.exported_by
        ORDER BY ae.exported_at DESC
        LIMIT 100
    """)
    for row in rows:
        row["exported_at"] = row["exported_at"].isoformat()
    return jsonify(rows)


# ─── Timer ────────────────────────────────────────────────────

@app.route("/api/room/<string:room_id>/timer", methods=["POST"])
@admin_required
def api_set_timer(room_id):
    data    = request.get_json(silent=True) or {}
    minutes = data.get("minutes")
    if not isinstance(minutes, int) or not (1 <= minutes <= 30):
        return jsonify({"error": "Minutes must be 1–30"}), 400
    set_room_timer(room_id, session["user_id"], minutes)
    lock_info = get_room_lock_info(room_id)
    socketio.emit("room_timer_set", {"room_id": room_id, "owner_id": session["user_id"],
                                     "lock_at": lock_info["lock_at"], "minutes": minutes},
                  to=room_id)
    return jsonify({"ok": True, "lock_at": lock_info["lock_at"]})


@app.route("/api/room/<string:room_id>/timer", methods=["DELETE"])
@admin_required
def api_clear_timer(room_id):
    clear_room_timer(room_id)
    socketio.emit("room_timer_cleared", {"room_id": room_id}, to=room_id)
    return jsonify({"ok": True})


# ─── Export log ───────────────────────────────────────────────

@app.route("/api/room/<string:room_id>/export", methods=["POST"])
@admin_required
def api_log_export(room_id):
    data  = request.get_json(silent=True) or {}
    count = data.get("student_count", 0)
    query("""INSERT INTO attendance_exports (room_id, exported_by, student_count)
             VALUES (%s,%s,%s)""", (room_id, session["user_id"], count), commit=True)
    return jsonify({"ok": True})


# ═══════════════════════════════════════════════════════════════
#  SOCKET.IO EVENTS
# ═══════════════════════════════════════════════════════════════

def _student_leave_room(student_id, room_id):
    query("DELETE FROM room_attendance WHERE room_id=%s AND student_id=%s",
          (room_id, student_id), commit=True)
    s = query("SELECT full_name FROM students WHERE student_id=%s", (student_id,), fetchone=True)
    name = s["full_name"] if s else student_id
    count = query("SELECT COUNT(*) AS c FROM room_attendance WHERE room_id=%s",
                  (room_id,), fetchone=True)["c"]
    socketio.emit("student_left", {"room_id": room_id, "student_id": student_id,
                                   "full_name": name, "student_count": count}, to=room_id)


def _admin_leave_room(admin_id, room_id):
    query("DELETE FROM admin_room_presence WHERE admin_id=%s", (admin_id,), commit=True)
    lock = get_room_lock_info(room_id)
    if lock and lock["owner_id"] == admin_id:
        clear_room_timer(room_id)
        socketio.emit("room_timer_cleared", {"room_id": room_id}, to=room_id)


@socketio.on("connect")
def on_connect():
    if "user_id" not in session:
        return False
    print(f"[Socket] Connected: {session['user_id']}")


@socketio.on("disconnect")
def on_disconnect():
    uid      = session.get("user_id")
    is_admin = session.get("is_admin")
    if not uid:
        return
    if is_admin:
        row = query("SELECT room_id FROM admin_room_presence WHERE admin_id=%s",
                    (uid,), fetchone=True)
        if row:
            leave_room(row["room_id"])
            _admin_leave_room(uid, row["room_id"])
    else:
        row = query("SELECT room_id FROM room_attendance WHERE student_id=%s",
                    (uid,), fetchone=True)
        if row:
            leave_room(row["room_id"])
            _student_leave_room(uid, row["room_id"])
    print(f"[Socket] Disconnected: {uid}")


@socketio.on("join_room")
def on_join_room(data):
    uid      = session.get("user_id")
    is_admin = session.get("is_admin")
    room_id  = (data or {}).get("room_id", "")
    if not uid or not room_id:
        return

    lock = get_room_lock_info(room_id)

    if not is_admin:
        # Block students from locked rooms
        if lock and lock["locked"]:
            emit("error", {"message": "This room is locked. You cannot join right now."})
            return
        # Leave previous room
        prev = query("SELECT room_id FROM room_attendance WHERE student_id=%s",
                     (uid,), fetchone=True)
        if prev and prev["room_id"] != room_id:
            leave_room(prev["room_id"])
            _student_leave_room(uid, prev["room_id"])
        query("INSERT IGNORE INTO room_attendance (room_id, student_id) VALUES (%s,%s)",
              (room_id, uid), commit=True)
    else:
        # Admin presence
        prev = query("SELECT room_id FROM admin_room_presence WHERE admin_id=%s",
                     (uid,), fetchone=True)
        if prev and prev["room_id"] != room_id:
            leave_room(prev["room_id"])
            _admin_leave_room(uid, prev["room_id"])
        query("INSERT INTO admin_room_presence (admin_id, room_id) VALUES (%s,%s) "
              "ON DUPLICATE KEY UPDATE room_id=%s, joined_at=NOW()",
              (uid, room_id, room_id), commit=True)

    join_room(room_id)

    if not is_admin:
        s = query("SELECT full_name FROM students WHERE student_id=%s", (uid,), fetchone=True)
        name  = s["full_name"] if s else uid
        count = query("SELECT COUNT(*) AS c FROM room_attendance WHERE room_id=%s",
                      (room_id,), fetchone=True)["c"]
        emit("room_joined", {"room_id": room_id, "student_count": count, "lock": lock})
        emit("student_joined", {"room_id": room_id, "student_id": uid,
                                 "full_name": name, "student_count": count}, to=room_id)
    else:
        emit("room_joined", {"room_id": room_id, "student_count": 0, "lock": lock})


@socketio.on("leave_room")
def on_leave_room(data):
    uid      = session.get("user_id")
    is_admin = session.get("is_admin")
    room_id  = (data or {}).get("room_id", "")
    if not uid or not room_id:
        return
    leave_room(room_id)
    if is_admin:
        _admin_leave_room(uid, room_id)
    else:
        _student_leave_room(uid, room_id)
    emit("room_left", {"room_id": room_id})


# ─── Entry ────────────────────────────────────────────────────

if __name__ == "__main__":
    socketio.run(app, host="0.0.0.0", port=int(os.getenv("PORT", 5000)),
                 debug=os.getenv("FLASK_DEBUG", "1") == "1",
                 allow_unsafe_werkzeug=True)