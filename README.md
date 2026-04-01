# A.M.S-UI — Setup Guide

## Project Structure

```
ams-ui/
├── app.py              ← Flask + SocketIO backend
├── requirements.txt    ← Python dependencies
├── .env.example        ← Copy to .env and fill in
├── schema.sql          ← MySQL database schema
└── static/             ← Frontend files (serve via Flask)
    ├── index.html
    ├── style.css
    └── script.js
```

---

## 1. MySQL Setup (Workbench)

1. Open **MySQL Workbench** and connect to your local instance.
2. Open `schema.sql` and run it (click the lightning bolt ⚡).
3. This creates the `ams_ui` database, all tables, seeds rooms and demo admin students.

---

## 2. Python Environment

```bash
# Create a virtual environment
python -m venv venv

# Activate it
# Windows:
venv\Scripts\activate
# macOS/Linux:
source venv/bin/activate

# Install dependencies
pip install -r requirements.txt
```

---

## 3. Environment Variables

```bash
cp .env.example .env
```

Edit `.env` and set your MySQL password:

```env
SECRET_KEY=your-long-random-secret
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=your_mysql_password
DB_NAME=ams_ui
```

---

## 4. Place Frontend Files

Put `index.html`, `style.css`, and `script.js` inside a `static/` folder
next to `app.py`:

```
ams-ui/
└── static/
    ├── index.html
    ├── style.css
    └── script.js
```

Flask serves static files automatically from the `static/` folder.

---

## 5. Run the Server

```bash
python app.py
```

Open your browser at: **http://localhost:5000**

---

## Admin / Demo Accounts

All the original demo student IDs are seeded as **admin** accounts (`is_admin=1`).
Regular students who self-register via the form get `is_admin=0`.

Admin features (only visible to admins):
- **Set Timer** — Locks the room after N minutes
- **Save Attendance** — Downloads a PDF attendance list

---

## Key Changes from the Old System

| Old (localStorage)              | New (Flask + MySQL)                     |
|---------------------------------|------------------------------------------|
| Students stored in browser      | `students` table in MySQL                |
| Room presence in localStorage   | `room_attendance` table + Socket.IO     |
| Room locks in localStorage      | `room_locks` table + server-side timers |
| Multi-tab sync via storage events | Socket.IO events broadcast to all clients |
| PDF generated from localStorage | PDF generated from live DB query         |
| No session — anyone can "login" | Flask session cookie, validated server-side |

---

## Socket.IO Events Reference

| Event (client → server) | Description |
|--------------------------|-------------|
| `join_room`              | Join a room `{ room_id }` |
| `leave_room`             | Leave a room `{ room_id }` |

| Event (server → client) | Description |
|--------------------------|-------------|
| `student_joined`         | Someone joined — includes updated count |
| `student_left`           | Someone left — includes updated count |
| `room_joined`            | Confirms you joined — includes lock state |
| `room_left`              | Confirms you left |
| `room_timer_set`         | Admin set a countdown `{ lock_at, minutes }` |
| `room_timer_cleared`     | Lock cleared |
| `room_locked`            | Timer expired — room is now locked |
| `error`                  | Server-side error message |
