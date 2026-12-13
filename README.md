# Northwest Samar State University — Student Grade Management System

A responsive, SQLite-backed grade and class-record application built with Python's standard library. It does not need external packages.

## Run locally

1. Install Python 3.9 or newer.
2. From this folder, run the app with Python:

   ```powershell
   python app.py
   ```

   If this workspace's virtual environment is selected, use `.\.venv\Scripts\python.exe app.py` instead.

3. Open <http://127.0.0.1:8000>.
4. Choose **Create account → First instructor setup** to create the first instructor login. Instructor setup is disabled after the first instructor account exists.
5. Sign in as the instructor to add student accounts, sections, subjects, and grades. Students can register with their Student ID or be added by an instructor.

Student passwords must be at least 10 characters. Scores are validated from 0 to 100. The weighted grade is Quiz 20%, Activities 20%, Midterm 30%, and Final Exam 30%; a total of 75 or higher is passing.

## Database and configuration

The SQLite database is created as `sgms.sqlite3` in this folder. Set `SGMS_DATABASE` to use another database file, `SGMS_HOST` to change the bind address, and `SGMS_PORT` to change the port. For deployment behind an HTTPS reverse proxy, set `SGMS_HTTPS=1` so the session cookie receives the `Secure` attribute. Do not expose the development server directly to the public internet.

## Tests

Run the focused backend tests with:

```powershell
python -m unittest -v
```
