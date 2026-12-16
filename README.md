# Northwest Samar State University
## Student Grade Management System

A responsive university gradebook with a student portal, instructor dashboard, weighted grade calculator, and local SQLite persistence. The application uses only Python's standard library; no package installation is required.

### Start the website

1. Install Python 3.9 or later.
2. Double-click `run.bat` (it uses the standard per-user Python launcher when available), or open a terminal in this folder and run:

   ```text
   python server.py
   ```

3. Open [http://127.0.0.1:8000](http://127.0.0.1:8000) in your browser. Keep the server window open while you use the site.
4. On the first launch, the terminal prints a randomly generated instructor username and password. Save the password; it is not shown again. Set `NSSU_ADMIN_USERNAME` and `NSSU_ADMIN_PASSWORD` before the first launch if you want to supply your own credentials.

The database, `nssu_grades.sqlite3`, is created beside the server and retains accounts, classes, and grades after a restart. Back it up to preserve records. Changing instructor environment variables after the first launch does not replace the saved account. To start over with new instructor credentials, stop the server and remove the database file; this permanently removes the saved class data.

Run the grade, score-validation, and isolated login/registration API tests with `python -m unittest -v test_server test_login_api`.

### Features

- **Welcome page:** Northwest Samar State University branding and a responsive entry point.
- **Grade calculator:** Accepts comma-separated quiz/activity scores and calculates the weighted total: quizzes 20%, activities 20%, midterm 30%, final 30%.
- **Instructor dashboard:** Password-protected roster and gradebook; create, update, and remove students, grades, sections, and subjects; search and sort class records; live class statistics; sample data and clear-grade actions.
- **Student portal:** Students can register or sign in with their Student ID and password. Each student can view only their own profile and subject grades.
- **Grade validation:** All score components are checked on both the server and in the browser. Scores must be between 0 and 100.
- **Persistence and account security:** SQLite storage, salted PBKDF2-SHA256 password hashes, expiring HttpOnly/SameSite session cookies, parameterized SQL, and instructor-only gradebook endpoints.
- **Sample data:** In the instructor gradebook, select **Load sample data**. The four demo student accounts use the password `DemoPass123!`. The sample action keeps existing records and can be run again safely.

### Grade equivalents

The demonstration maps 97–100 to 1.00, then uses 3-point bands from 1.25 (94–96) through 2.75 (76–78), 3.00 (75), and 5.00 (below 75). A total of 75 or higher is passing. Remarks describe the grade band. Confirm that these demonstration equivalents match the university's current official grading policy before using the system for actual academic decisions.

### Local demonstration scope

The server binds to `127.0.0.1` and is intended for a local project demonstration. It is not configured for deployment on a public network: public hosting would require HTTPS, a production server, hardened account enrollment and recovery, backups, and institutional privacy/security review. Student self-registration creates a student account only; instructors add and update official grade records.