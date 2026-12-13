import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse


ROOT = Path(__file__).resolve().parent
DB_PATH = Path(os.environ.get("SGMS_DATABASE", str(ROOT / "sgms.sqlite3")))
HOST = os.environ.get("SGMS_HOST", "127.0.0.1")
PORT = int(os.environ.get("SGMS_PORT", "8000"))
SESSION_SECONDS = 60 * 60 * 12
PASSWORD_ITERATIONS = 310_000
DB_LOCK = threading.RLock()
USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9._-]{3,40}$")
STUDENT_ID_PATTERN = re.compile(r"^[A-Za-z0-9-]{2,30}$")
EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


@contextmanager
def connect():
    connection = sqlite3.connect(DB_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA journal_mode = WAL")
    try:
        yield connection
    except Exception:
        connection.rollback()
        raise
    else:
        connection.commit()
    finally:
        connection.close()


def initialize():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with DB_LOCK, connect() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('instructor', 'student')),
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sections (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL UNIQUE COLLATE NOCASE
            );
            CREATE TABLE IF NOT EXISTS subjects (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL UNIQUE COLLATE NOCASE
            );
            CREATE TABLE IF NOT EXISTS students (
                user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                full_name TEXT NOT NULL,
                section_id INTEGER REFERENCES sections(id) ON DELETE SET NULL,
                email TEXT NOT NULL DEFAULT '',
                year_level TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS grades (
                id INTEGER PRIMARY KEY,
                student_id INTEGER NOT NULL REFERENCES students(user_id) ON DELETE CASCADE,
                subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
                quiz REAL NOT NULL CHECK (quiz BETWEEN 0 AND 100),
                activity REAL NOT NULL CHECK (activity BETWEEN 0 AND 100),
                midterm REAL NOT NULL CHECK (midterm BETWEEN 0 AND 100),
                final_exam REAL NOT NULL CHECK (final_exam BETWEEN 0 AND 100),
                UNIQUE(student_id, subject_id)
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                csrf_token TEXT NOT NULL,
                expires_at INTEGER NOT NULL
            );
            INSERT OR IGNORE INTO sections(name) VALUES ('BSIT - 1A');
            INSERT OR IGNORE INTO subjects(name) VALUES ('General');
            """
        )


def password_digest(password, salt=None):
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS
    )
    return f"{salt.hex()}:{digest.hex()}"


def verify_password(password, encoded):
    try:
        salt_hex, digest_hex = encoded.split(":", 1)
        salt = bytes.fromhex(salt_hex)
    except (ValueError, AttributeError):
        return False
    actual = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS
    )
    return hmac.compare_digest(actual.hex(), digest_hex)


def grade_details(quiz, activity, midterm, final_exam):
    total = round(quiz * 0.2 + activity * 0.2 + midterm * 0.3 + final_exam * 0.3, 2)
    equivalents = [
        (97, "1.00"),
        (94, "1.25"),
        (91, "1.50"),
        (88, "1.75"),
        (85, "2.00"),
        (82, "2.25"),
        (79, "2.50"),
        (76, "2.75"),
        (75, "3.00"),
    ]
    equivalent = next((value for threshold, value in equivalents if total >= threshold), "5.00")
    passed = total >= 75
    if not passed:
        remark = "Needs improvement"
    elif total >= 97:
        remark = "Outstanding"
    elif total >= 90:
        remark = "Excellent"
    elif total >= 85:
        remark = "Very good"
    elif total >= 80:
        remark = "Good"
    else:
        remark = "Satisfactory"
    return {
        "total": total,
        "equivalent": equivalent,
        "status": "Passed" if passed else "Failed",
        "remark": remark,
    }


class APIError(Exception):
    def __init__(self, message, status=HTTPStatus.BAD_REQUEST):
        super().__init__(message)
        self.status = status


class Handler(BaseHTTPRequestHandler):
    server_version = "NorthwestSamarSGMS/1.0"

    def log_message(self, fmt, *args):
        print("%s - %s" % (self.address_string(), fmt % args))

    def send_json(self, status, value, headers=None):
        body = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'")
        if headers:
            for name, value in headers.items():
                self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise APIError("Invalid request size.")
        if length < 0 or length > 1_000_000:
            raise APIError("Request is too large.", HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
        try:
            raw = self.rfile.read(length)
            value = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise APIError("Please provide valid JSON.")
        if not isinstance(value, dict):
            raise APIError("Invalid request data.")
        return value

    def send_error_json(self, error):
        self.send_json(error.status, {"error": str(error)})

    def current_user(self, require_csrf=False):
        cookie = SimpleCookie()
        cookie.load(self.headers.get("Cookie", ""))
        morsel = cookie.get("sgms_session")
        if morsel is None:
            raise APIError("Please sign in to continue.", HTTPStatus.UNAUTHORIZED)
        token_hash = hashlib.sha256(morsel.value.encode("utf-8")).hexdigest()
        with connect() as db:
            row = db.execute(
                """SELECT s.csrf_token, u.id, u.username, u.role
                   FROM sessions s JOIN users u ON u.id=s.user_id
                   WHERE s.token_hash=? AND s.expires_at>?""",
                (token_hash, int(time.time())),
            ).fetchone()
        if row is None:
            raise APIError("Your session has expired. Please sign in again.", HTTPStatus.UNAUTHORIZED)
        if require_csrf and not hmac.compare_digest(
            row["csrf_token"], self.headers.get("X-CSRF-Token", "")
        ):
            raise APIError("Your session token is invalid. Refresh and try again.", HTTPStatus.FORBIDDEN)
        return dict(row)

    def require_role(self, user, role):
        if user["role"] != role:
            raise APIError("You do not have permission to perform this action.", HTTPStatus.FORBIDDEN)

    def do_GET(self):
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            try:
                self.api_get(path)
            except APIError as error:
                self.send_error_json(error)
            except sqlite3.IntegrityError:
                self.send_json(HTTPStatus.CONFLICT, {"error": "That record already exists or is still in use."})
            return
        self.serve_static(path)

    def do_POST(self):
        try:
            path = urlparse(self.path).path
            data = self.read_json()
            if path == "/api/login":
                self.login(data)
                return
            if path == "/api/register":
                self.register(data)
                return
            user = self.current_user(require_csrf=True)
            self.api_post(path, data, user)
        except APIError as error:
            self.send_error_json(error)
        except sqlite3.IntegrityError:
            self.send_json(HTTPStatus.CONFLICT, {"error": "That record already exists or is still in use."})

    def do_PUT(self):
        try:
            data = self.read_json()
            user = self.current_user(require_csrf=True)
            self.api_update(urlparse(self.path).path, data, user)
        except APIError as error:
            self.send_error_json(error)
        except sqlite3.IntegrityError:
            self.send_json(HTTPStatus.CONFLICT, {"error": "That record already exists or is still in use."})

    def do_DELETE(self):
        try:
            user = self.current_user(require_csrf=True)
            self.api_delete(urlparse(self.path).path, user)
        except APIError as error:
            self.send_error_json(error)
        except sqlite3.IntegrityError:
            self.send_json(HTTPStatus.CONFLICT, {"error": "That record already exists or is still in use."})

    def login(self, data):
        username = str(data.get("username", "")).strip()
        password = str(data.get("password", ""))
        with connect() as db:
            user = db.execute(
                "SELECT id, username, password_hash, role FROM users WHERE username=? COLLATE NOCASE",
                (username,),
            ).fetchone()
        if user is None or not verify_password(password, user["password_hash"]):
            raise APIError("The username, student ID, or password is incorrect.", HTTPStatus.UNAUTHORIZED)
        token = secrets.token_urlsafe(32)
        csrf = secrets.token_urlsafe(24)
        secure = "; Secure" if os.environ.get("SGMS_HTTPS") == "1" else ""
        with connect() as db:
            db.execute("DELETE FROM sessions WHERE expires_at<=?", (int(time.time()),))
            db.execute(
                "INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at) VALUES(?,?,?,?)",
                (
                    hashlib.sha256(token.encode("utf-8")).hexdigest(),
                    user["id"],
                    csrf,
                    int(time.time()) + SESSION_SECONDS,
                ),
            )
        self.send_json(
            HTTPStatus.OK,
            {"user": {"id": user["id"], "username": user["username"], "role": user["role"]}, "csrf": csrf},
            {"Set-Cookie": f"sgms_session={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={SESSION_SECONDS}{secure}"},
        )

    def register(self, data):
        role = data.get("role", "student")
        username = str(data.get("username", "")).strip()
        full_name = str(data.get("full_name", "")).strip()
        password = str(data.get("password", ""))
        if not USERNAME_PATTERN.fullmatch(username):
            raise APIError("Use a username or student ID with 3-40 letters, numbers, dots, dashes, or underscores.")
        if len(password) < 10 or len(password) > 256:
            raise APIError("Password must be between 10 and 256 characters.")
        if role not in ("student", "instructor"):
            raise APIError("Invalid account type.")
        if role == "student":
            if not STUDENT_ID_PATTERN.fullmatch(username):
                raise APIError("Student ID may contain 2-30 letters, numbers, or dashes.")
            if len(full_name) < 2 or len(full_name) > 100:
                raise APIError("Enter the student's full name.")
        elif len(full_name) < 2 or len(full_name) > 100:
            full_name = username
        email, year_level = self.validate_contact_fields(data)
        with DB_LOCK, connect() as db:
            db.execute("BEGIN IMMEDIATE")
            instructor_exists = db.execute(
                "SELECT 1 FROM users WHERE role='instructor' LIMIT 1"
            ).fetchone()
            if role == "instructor" and instructor_exists:
                raise APIError("Instructor setup is already complete. Ask an instructor to create your account.", HTTPStatus.FORBIDDEN)
            user_id = db.execute(
                "INSERT INTO users(username,password_hash,role,created_at) VALUES(?,?,?,?)",
                (username, password_digest(password), role, int(time.time())),
            ).lastrowid
            if role == "student":
                try:
                    section_id = int(data["section_id"]) if data.get("section_id") else None
                except (TypeError, ValueError):
                    raise APIError("Choose a valid section.")
                db.execute(
                    "INSERT INTO students(user_id,full_name,section_id,email,year_level) VALUES(?,?,?,?,?)",
                    (
                        user_id,
                        full_name,
                        section_id,
                        email,
                        year_level,
                    ),
                )
        self.send_json(HTTPStatus.CREATED, {"message": "Account created. You can now sign in."})

    def api_get(self, path):
        if path == "/api/me":
            try:
                user = self.current_user()
            except APIError as error:
                if error.status == HTTPStatus.UNAUTHORIZED:
                    self.send_json(HTTPStatus.OK, {"user": None})
                    return
                raise
            with connect() as db:
                profile = None
                if user["role"] == "student":
                    profile = db.execute(
                        """SELECT s.full_name, s.email, s.year_level, sec.name AS section
                           FROM students s LEFT JOIN sections sec ON sec.id=s.section_id
                           WHERE s.user_id=?""",
                        (user["id"],),
                    ).fetchone()
            csrf = user.pop("csrf_token")
            self.send_json(HTTPStatus.OK, {"user": user, "csrf": csrf, "profile": dict(profile) if profile else None})
            return
        if path == "/api/sections":
            with connect() as db:
                sections = db.execute("SELECT id,name FROM sections ORDER BY name").fetchall()
            self.send_json(HTTPStatus.OK, {"sections": [dict(row) for row in sections]})
            return
        if path == "/api/subjects":
            with connect() as db:
                subjects = db.execute("SELECT id,name FROM subjects ORDER BY name").fetchall()
            self.send_json(HTTPStatus.OK, {"subjects": [dict(row) for row in subjects]})
            return
        user = self.current_user()
        if path == "/api/grades":
            from urllib.parse import parse_qs
            query = parse_qs(urlparse(self.path).query)
            try:
                student_id = int(query.get("student_id", [""])[0])
                subject_id = int(query.get("subject_id", [""])[0])
            except ValueError:
                raise APIError("Choose a valid student and subject.")
            if user["role"] == "student" and user["id"] != student_id:
                raise APIError("You do not have permission to view this record.", HTTPStatus.FORBIDDEN)
            with connect() as db:
                row = db.execute(
                    """SELECT quiz,activity,midterm,final_exam FROM grades
                       WHERE student_id=? AND subject_id=?""",
                    (student_id, subject_id),
                ).fetchone()
            self.send_json(HTTPStatus.OK, {"grades": dict(row) if row else None})
            return
        if path == "/api/students":
            self.require_role(user, "instructor")
            query = urlparse(self.path).query
            from urllib.parse import parse_qs
            subject_values = parse_qs(query).get("subject_id", [])
            try:
                subject_id = int(subject_values[0]) if subject_values else None
            except ValueError:
                raise APIError("Invalid subject.")
            with connect() as db:
                if subject_id is None:
                    subject = db.execute("SELECT id FROM subjects ORDER BY id LIMIT 1").fetchone()
                    subject_id = subject["id"] if subject else 0
                rows = db.execute(
                    """SELECT u.id, u.username, s.full_name, s.email, s.year_level,
                              s.section_id, sec.name AS section,
                              g.quiz, g.activity, g.midterm, g.final_exam
                       FROM users u JOIN students s ON s.user_id=u.id
                       LEFT JOIN sections sec ON sec.id=s.section_id
                       LEFT JOIN grades g ON g.student_id=u.id AND g.subject_id=?
                       WHERE u.role='student'""",
                    (subject_id,),
                ).fetchall()
            students = []
            for row in rows:
                student = dict(row)
                if student["quiz"] is not None:
                    student.update(grade_details(student["quiz"], student["activity"], student["midterm"], student["final_exam"]))
                else:
                    student.update({
                        "quiz": None,
                        "activity": None,
                        "midterm": None,
                        "final_exam": None,
                        "total": None,
                        "equivalent": None,
                        "status": "Not graded",
                        "remark": "Awaiting grades",
                    })
                students.append(student)
            students.sort(key=lambda student: (
                student["total"] is None,
                -(student["total"] if student["total"] is not None else 0),
                student["full_name"].casefold(),
            ))
            self.send_json(HTTPStatus.OK, {"students": students, "subject_id": subject_id})
            return
        if path == "/api/student-records":
            self.require_role(user, "student")
            with connect() as db:
                profile = db.execute(
                    """SELECT u.username, s.full_name,s.email,s.year_level,sec.name AS section
                       FROM users u JOIN students s ON s.user_id=u.id
                       LEFT JOIN sections sec ON sec.id=s.section_id WHERE u.id=?""",
                    (user["id"],),
                ).fetchone()
                grades = db.execute(
                    """SELECT sub.name AS subject,g.quiz,g.activity,g.midterm,g.final_exam
                       FROM grades g JOIN subjects sub ON sub.id=g.subject_id
                       WHERE g.student_id=? ORDER BY sub.name""",
                    (user["id"],),
                ).fetchall()
            records = []
            for grade in grades:
                record = dict(grade)
                record.update(grade_details(record["quiz"], record["activity"], record["midterm"], record["final_exam"]))
                records.append(record)
            average = round(sum(record["total"] for record in records) / len(records), 2) if records else None
            summary = grade_details(average, average, average, average) if average is not None else None
            self.send_json(HTTPStatus.OK, {"profile": dict(profile), "grades": records, "average": average, "performance": summary})
            return
        raise APIError("Not found.", HTTPStatus.NOT_FOUND)

    @staticmethod
    def validate_scores(data):
        scores = {}
        for field in ("quiz", "activity", "midterm", "final_exam"):
            try:
                value = float(data.get(field))
            except (TypeError, ValueError):
                raise APIError(f"{field.replace('_', ' ').title()} must be a number from 0 to 100.")
            if not 0 <= value <= 100:
                raise APIError(f"{field.replace('_', ' ').title()} must be between 0 and 100.")
            scores[field] = value
        return scores

    @staticmethod
    def validate_contact_fields(data):
        email = str(data.get("email", "")).strip()
        year_level = str(data.get("year_level", "")).strip()
        if email and (len(email) > 254 or not EMAIL_PATTERN.fullmatch(email)):
            raise APIError("Enter a valid email address up to 254 characters.")
        if len(year_level) > 40:
            raise APIError("Year level must be 40 characters or fewer.")
        return email, year_level

    @staticmethod
    def validate_student_fields(data, creating=False):
        username = str(data.get("username", "")).strip()
        full_name = str(data.get("full_name", "")).strip()
        if not STUDENT_ID_PATTERN.fullmatch(username):
            raise APIError("Student ID may contain 2-30 letters, numbers, or dashes.")
        if len(full_name) < 2 or len(full_name) > 100:
            raise APIError("Student name must be between 2 and 100 characters.")
        password = str(data.get("password", ""))
        if creating and (len(password) < 10 or len(password) > 256):
            raise APIError("Student password must be between 10 and 256 characters.")
        if password and (len(password) < 10 or len(password) > 256):
            raise APIError("Password must be between 10 and 256 characters.")
        try:
            section_id = int(data["section_id"]) if data.get("section_id") else None
        except (TypeError, ValueError):
            raise APIError("Choose a valid section.")
        if section_id is not None:
            with connect() as db:
                exists = db.execute("SELECT 1 FROM sections WHERE id=?", (section_id,)).fetchone()
            if not exists:
                raise APIError("Choose a valid section.")
        return username, full_name, password, section_id

    def api_post(self, path, data, user):
        self.require_role(user, "instructor")
        if path == "/api/students":
            username, full_name, password, section_id = self.validate_student_fields(data, creating=True)
            scores = self.validate_scores(data)
            email, year_level = self.validate_contact_fields(data)
            try:
                subject_id = int(data.get("subject_id"))
            except (TypeError, ValueError):
                raise APIError("Choose a valid subject.")
            with connect() as db:
                cursor = db.execute(
                    "INSERT INTO users(username,password_hash,role,created_at) VALUES(?,?,?,?)",
                    (username, password_digest(password), "student", int(time.time())),
                )
                student_id = cursor.lastrowid
                db.execute(
                    """INSERT INTO students(user_id,full_name,section_id,email,year_level)
                       VALUES(?,?,?,?,?)""",
                    (
                        student_id, full_name, section_id,
                        email, year_level,
                    ),
                )
                db.execute(
                    """INSERT INTO grades(student_id,subject_id,quiz,activity,midterm,final_exam)
                       VALUES(?,?,?,?,?,?)""",
                    (student_id, subject_id, scores["quiz"], scores["activity"], scores["midterm"], scores["final_exam"]),
                )
            self.send_json(HTTPStatus.CREATED, {"message": "Student account and grades added."})
            return
        if path == "/api/grades":
            try:
                student_id = int(data.get("student_id"))
                subject_id = int(data.get("subject_id"))
            except (TypeError, ValueError):
                raise APIError("Choose a valid student and subject.")
            scores = self.validate_scores(data)
            with connect() as db:
                db.execute(
                    """INSERT INTO grades(student_id,subject_id,quiz,activity,midterm,final_exam)
                       VALUES(?,?,?,?,?,?)
                       ON CONFLICT(student_id,subject_id) DO UPDATE SET
                       quiz=excluded.quiz,activity=excluded.activity,
                       midterm=excluded.midterm,final_exam=excluded.final_exam""",
                    (student_id, subject_id, scores["quiz"], scores["activity"], scores["midterm"], scores["final_exam"]),
                )
            self.send_json(HTTPStatus.OK, {"message": "Grades saved."})
            return
        if path in ("/api/sections", "/api/subjects"):
            name = str(data.get("name", "")).strip()
            if len(name) < 2 or len(name) > 80:
                raise APIError("Name must be between 2 and 80 characters.")
            table = "sections" if path.endswith("sections") else "subjects"
            with connect() as db:
                db.execute(f"INSERT INTO {table}(name) VALUES(?)", (name,))
            self.send_json(HTTPStatus.CREATED, {"message": f"{name} added."})
            return
        if path == "/api/students/sample":
            with connect() as db:
                subject = db.execute("SELECT id FROM subjects ORDER BY id LIMIT 1").fetchone()
                section = db.execute("SELECT id FROM sections ORDER BY id LIMIT 1").fetchone()
                if subject is None or section is None:
                    raise APIError("Add at least one subject and section first.")
                sample_rows = [
                    ("Mika Santos", "STU-1001", 94, 91, 92, 96),
                    ("Daniel Reyes", "STU-1002", 88, 93, 87, 90),
                    ("Alyssa Cruz", "STU-1003", 78, 84, 82, 85),
                    ("Noah Garcia", "STU-1004", 68, 72, 70, 74),
                ]
                added = 0
                for name, student_id, quiz, activity, midterm, final_exam in sample_rows:
                    exists = db.execute("SELECT 1 FROM users WHERE username=? COLLATE NOCASE", (student_id,)).fetchone()
                    if exists:
                        continue
                    sid = db.execute(
                        "INSERT INTO users(username,password_hash,role,created_at) VALUES(?,?,?,?)",
                        (student_id, password_digest(secrets.token_urlsafe(16)), "student", int(time.time())),
                    ).lastrowid
                    db.execute(
                        "INSERT INTO students(user_id,full_name,section_id) VALUES(?,?,?)",
                        (sid, name, section["id"]),
                    )
                    db.execute(
                        "INSERT INTO grades(student_id,subject_id,quiz,activity,midterm,final_exam) VALUES(?,?,?,?,?,?)",
                        (sid, subject["id"], quiz, activity, midterm, final_exam),
                    )
                    added += 1
            self.send_json(HTTPStatus.OK, {"message": f"Added {added} sample students."})
            return
        raise APIError("Not found.", HTTPStatus.NOT_FOUND)

    def api_update(self, path, data, user):
        self.require_role(user, "instructor")
        student_match = re.fullmatch(r"/api/students/(\d+)", path)
        grade_match = re.fullmatch(r"/api/grades/(\d+)", path)
        section_match = re.fullmatch(r"/api/sections/(\d+)", path)
        subject_match = re.fullmatch(r"/api/subjects/(\d+)", path)
        if section_match or subject_match:
            name = str(data.get("name", "")).strip()
            if len(name) < 2 or len(name) > 80:
                raise APIError("Name must be between 2 and 80 characters.")
            table = "sections" if section_match else "subjects"
            record_id = int((section_match or subject_match).group(1))
            with connect() as db:
                cursor = db.execute(f"UPDATE {table} SET name=? WHERE id=?", (name, record_id))
                if cursor.rowcount == 0:
                    raise APIError("Record not found.", HTTPStatus.NOT_FOUND)
            self.send_json(HTTPStatus.OK, {"message": f"{name} updated."})
            return
        if student_match:
            student_id = int(student_match.group(1))
            username, full_name, password, section_id = self.validate_student_fields(data)
            email, year_level = self.validate_contact_fields(data)
            with connect() as db:
                exists = db.execute("SELECT 1 FROM students WHERE user_id=?", (student_id,)).fetchone()
                if not exists:
                    raise APIError("Student not found.", HTTPStatus.NOT_FOUND)
                db.execute(
                    "UPDATE users SET username=? WHERE id=?",
                    (username, student_id),
                )
                if password:
                    db.execute("UPDATE users SET password_hash=? WHERE id=?", (password_digest(password), student_id))
                db.execute(
                    """UPDATE students SET full_name=?,section_id=?,email=?,year_level=?
                       WHERE user_id=?""",
                    (
                        full_name, section_id, email,
                        year_level, student_id,
                    ),
                )
            self.send_json(HTTPStatus.OK, {"message": "Student information updated."})
            return
        if grade_match:
            student_id = int(grade_match.group(1))
            try:
                subject_id = int(data.get("subject_id"))
            except (TypeError, ValueError):
                raise APIError("Choose a valid subject.")
            scores = self.validate_scores(data)
            with connect() as db:
                db.execute(
                    """INSERT INTO grades(student_id,subject_id,quiz,activity,midterm,final_exam)
                       VALUES(?,?,?,?,?,?)
                       ON CONFLICT(student_id,subject_id) DO UPDATE SET
                       quiz=excluded.quiz,activity=excluded.activity,
                       midterm=excluded.midterm,final_exam=excluded.final_exam""",
                    (student_id, subject_id, scores["quiz"], scores["activity"], scores["midterm"], scores["final_exam"]),
                )
            self.send_json(HTTPStatus.OK, {"message": "Grades updated."})
            return
        raise APIError("Not found.", HTTPStatus.NOT_FOUND)

    def api_delete(self, path, user):
        if path == "/api/logout":
            cookie = SimpleCookie()
            cookie.load(self.headers.get("Cookie", ""))
            morsel = cookie.get("sgms_session")
            if morsel:
                with connect() as db:
                    db.execute(
                        "DELETE FROM sessions WHERE token_hash=?",
                        (hashlib.sha256(morsel.value.encode("utf-8")).hexdigest(),),
                    )
            self.send_json(
                HTTPStatus.OK,
                {"message": "Signed out."},
                {"Set-Cookie": "sgms_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"},
            )
            return
        self.require_role(user, "instructor")
        student_match = re.fullmatch(r"/api/students/(\d+)", path)
        if student_match:
            with connect() as db:
                cursor = db.execute("DELETE FROM users WHERE id=? AND role='student'", (int(student_match.group(1)),))
                if cursor.rowcount == 0:
                    raise APIError("Student not found.", HTTPStatus.NOT_FOUND)
            self.send_json(HTTPStatus.OK, {"message": "Student record deleted."})
            return
        if path == "/api/students":
            with connect() as db:
                db.execute("DELETE FROM users WHERE role='student'")
            self.send_json(HTTPStatus.OK, {"message": "All student records cleared."})
            return
        metadata_match = re.fullmatch(r"/api/(sections|subjects)/(\d+)", path)
        if metadata_match:
            table, record_id = metadata_match.group(1), int(metadata_match.group(2))
            with connect() as db:
                if table == "subjects" and db.execute("SELECT COUNT(*) FROM subjects").fetchone()[0] <= 1:
                    raise APIError("At least one subject must remain.")
                cursor = db.execute(f"DELETE FROM {table} WHERE id=?", (record_id,))
                if cursor.rowcount == 0:
                    raise APIError("Record not found.", HTTPStatus.NOT_FOUND)
            self.send_json(HTTPStatus.OK, {"message": "Record deleted."})
            return
        raise APIError("Not found.", HTTPStatus.NOT_FOUND)

    def serve_static(self, path):
        routes = {
            "/": ("index.html", "text/html; charset=utf-8"),
            "/index.html": ("index.html", "text/html; charset=utf-8"),
            "/styles.css": ("styles.css", "text/css; charset=utf-8"),
            "/app.js": ("app.js", "text/javascript; charset=utf-8"),
        }
        route = routes.get(path)
        if route is None:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        filename, content_type = route
        try:
            content = (ROOT / filename).read_bytes()
        except OSError:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(content)


if __name__ == "__main__":
    initialize()
    print(f"Student Grade Management System: http://{HOST}:{PORT}")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
