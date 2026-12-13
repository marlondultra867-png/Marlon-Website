import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import app


class GradeCalculationTests(unittest.TestCase):
    def test_weighted_grade_and_pass_boundary(self):
        grade = app.grade_details(80, 90, 70, 100)
        self.assertEqual(grade, {
            "total": 85.0,
            "equivalent": "2.00",
            "status": "Passed",
            "remark": "Very good",
        })
        self.assertEqual(app.grade_details(75, 75, 75, 75)["status"], "Passed")
        self.assertEqual(app.grade_details(74.99, 74.99, 74.99, 74.99)["status"], "Failed")

    def test_grade_equivalent_thresholds(self):
        expected = [(97, "1.00"), (94, "1.25"), (91, "1.50"), (88, "1.75"), (85, "2.00"), (82, "2.25"), (79, "2.50"), (76, "2.75"), (75, "3.00"), (74.99, "5.00")]
        for score, equivalent in expected:
            with self.subTest(score=score):
                self.assertEqual(app.grade_details(score, score, score, score)["equivalent"], equivalent)

    def test_score_validation_rejects_out_of_range_values(self):
        for value in (-0.01, 100.01, "not a score", None):
            with self.subTest(value=value), self.assertRaises(app.APIError):
                app.Handler.validate_scores({"quiz": value, "activity": 0, "midterm": 0, "final_exam": 0})

    def test_contact_validation_rejects_invalid_email_and_long_year(self):
        for contact in ({"email": "not-an-email"}, {"year_level": "x" * 41}):
            with self.subTest(contact=contact), self.assertRaises(app.APIError):
                app.Handler.validate_contact_fields(contact)

    def test_password_hash_is_salted_and_verified(self):
        first = app.password_digest("correct horse battery staple")
        second = app.password_digest("correct horse battery staple")
        self.assertNotEqual(first, second)
        self.assertTrue(app.verify_password("correct horse battery staple", first))
        self.assertFalse(app.verify_password("wrong password", first))

    def test_database_initialization_creates_default_section_and_subject(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(app, "DB_PATH", Path(folder) / "grades.sqlite3"):
            app.initialize()
            with app.connect() as db:
                self.assertEqual(db.execute("SELECT name FROM sections").fetchone()["name"], "BSIT - 1A")
                self.assertEqual(db.execute("SELECT name FROM subjects").fetchone()["name"], "General")


if __name__ == "__main__":
    unittest.main()
