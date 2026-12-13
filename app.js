const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const state = {
  user: null,
  profile: null,
  csrf: "",
  students: [],
  sections: [],
  subjects: [],
  activeSubjectId: "",
  editingStudent: null,
  editingGradeStudentId: null,
  currentView: "dashboard",
};

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));
const initials = (name) => String(name || "?").trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase();
const scoreText = (score) => score === null || score === undefined ? "—" : Number(score).toFixed(2).replace(/\.00$/, "");
const gradeDetails = (quiz, activity, midterm, finalExam) => {
  const total = Math.round((quiz * .2 + activity * .2 + midterm * .3 + finalExam * .3) * 100) / 100;
  const equivalent = [[97, "1.00"], [94, "1.25"], [91, "1.50"], [88, "1.75"], [85, "2.00"], [82, "2.25"], [79, "2.50"], [76, "2.75"], [75, "3.00"]]
    .find(([threshold]) => total >= threshold)?.[1] || "5.00";
  const passed = total >= 75;
  const remark = !passed ? "Needs improvement" : total >= 97 ? "Outstanding" : total >= 90 ? "Excellent" : total >= 85 ? "Very good" : total >= 80 ? "Good" : "Satisfactory";
  return { total, equivalent, status: passed ? "Passed" : "Failed", remark };
};

async function api(path, options = {}) {
  const method = options.method || "GET";
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (state.csrf && !["GET", "HEAD"].includes(method)) headers["X-CSRF-Token"] = state.csrf;
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  let result;
  try { result = await response.json(); } catch { result = {}; }
  if (!response.ok) {
    if (response.status === 401 && state.user) {
      state.user = null;
      state.csrf = "";
      showAuth();
      toast("Your session expired. Please sign in again.", true);
    }
    throw new Error(result.error || "Something went wrong. Please try again.");
  }
  return result;
}

function toast(message, error = false) {
  const item = document.createElement("div");
  item.className = `toast${error ? " error" : ""}`;
  item.innerHTML = `<span class="toast-icon" aria-hidden="true">${error ? "!" : "✓"}</span><span>${escapeHtml(message)}</span>`;
  $("#toast-region").append(item);
  window.setTimeout(() => item.remove(), 4200);
}

function showWelcome() {
  $("#welcome-screen").classList.remove("hidden");
  $("#auth-screen").classList.add("hidden");
  $("#app-screen").classList.add("hidden");
}

function showAuth() {
  $("#welcome-screen").classList.add("hidden");
  $("#auth-screen").classList.remove("hidden");
  $("#app-screen").classList.add("hidden");
  $("#login-form").classList.remove("hidden");
  $("#register-form").classList.add("hidden");
  $("#show-login").classList.add("active");
  $("#show-register").classList.remove("active");
  $("#show-login").setAttribute("aria-selected", "true");
  $("#show-register").setAttribute("aria-selected", "false");
  $("#auth-title").textContent = "Sign in to your account";
  $("#auth-subtitle").textContent = "Enter your details to access your academic portal.";
}

function fillSelect(select, items, placeholder, selectedValue = "") {
  const current = String(selectedValue || select.value || "");
  select.replaceChildren();
  if (placeholder) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = placeholder;
    select.append(option);
  }
  for (const item of items) {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = item.name;
    select.append(option);
  }
  if (items.some((item) => String(item.id) === current)) select.value = current;
}

async function showApp(user, csrf, profile = null) {
  state.user = user;
  state.csrf = csrf || "";
  state.profile = profile;
  $("#welcome-screen").classList.add("hidden");
  $("#auth-screen").classList.add("hidden");
  $("#app-screen").classList.remove("hidden");
  const isInstructor = user.role === "instructor";
  $$(".instructor-only").forEach((el) => el.classList.toggle("hidden", !isInstructor));
  $$(".student-only").forEach((el) => el.classList.toggle("hidden", isInstructor));
  $("#instructor-dashboard").classList.toggle("hidden", !isInstructor);
  $("#student-dashboard").classList.toggle("hidden", isInstructor);
  const displayName = isInstructor ? user.username : (profile?.full_name || user.username);
  $("#header-user-name").textContent = displayName;
  $("#header-user-role").textContent = isInstructor ? "Instructor" : "Student";
  $("#user-avatar").textContent = initials(displayName);
  $("#greeting-heading").textContent = `${greeting()}, ${displayName.split(" ")[0]}`;
  $("#greeting-subtitle").textContent = isInstructor
    ? "Here's what's happening with your class today."
    : "Welcome to your personal academic portal.";
  $("#today-label").textContent = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(new Date());
  navigate(isInstructor ? "dashboard" : "dashboard");
  try {
    if (isInstructor) await loadInstructorData();
    else await loadStudentData();
  } catch (error) {
    toast(error.message, true);
  }
}

function greeting() {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

function navigate(view) {
  if (!$("#view-" + view)) return;
  state.currentView = view;
  $$(".view-section").forEach((section) => section.classList.toggle("hidden", section.id !== `view-${view}`));
  $$(".side-nav [data-nav]").forEach((link) => link.classList.toggle("active", link.dataset.nav === view));
  const label = { dashboard: "Overview", "class-record": "Class record", calculator: "Grade calculator", management: "Students & classes", "my-grades": "My grades" }[view] || "Overview";
  $("#current-page-label").textContent = label;
  closeMobileMenu();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function loadAuthSections() {
  try {
    const data = await api("/api/sections");
    fillSelect($("#register-section"), data.sections, "Select a section");
  } catch (error) {
    toast(`Could not load sections: ${error.message}`, true);
  }
}

async function loadInstructorData() {
  const [sectionData, subjectData] = await Promise.all([api("/api/sections"), api("/api/subjects")]);
  state.sections = sectionData.sections;
  state.subjects = subjectData.subjects;
  if (!state.subjects.length) throw new Error("Add a subject before managing grades.");
  if (!state.activeSubjectId || !state.subjects.some((subject) => String(subject.id) === String(state.activeSubjectId))) {
    state.activeSubjectId = String(state.subjects[0].id);
  }
  fillSelect($("#record-subject"), state.subjects, "", state.activeSubjectId);
  fillSelect($("#student-subject"), state.subjects, "", state.activeSubjectId);
  fillSelect($("#grade-subject"), state.subjects, "", state.activeSubjectId);
  fillSelect($("#student-section"), state.sections, "No section assigned");
  fillSelect($("#register-section"), state.sections, "Select a section");
  renderMetadata();
  await loadStudents();
}

async function loadStudents() {
  const response = await api(`/api/students?subject_id=${encodeURIComponent(state.activeSubjectId)}`);
  state.students = response.students;
  renderStudents();
}

async function loadStudentData() {
  const response = await api("/api/student-records");
  state.profile = response.profile;
  renderStudent(response);
}

function renderStudents() {
  const visible = filterStudents(state.students, $("#record-search").value);
  $("#class-table-body").innerHTML = visible.map((student, index) => {
    const rank = state.students.findIndex((entry) => entry.id === student.id) + 1;
    const statusClass = student.status === "Failed" ? " failed" : "";
    return `<tr>
      <td class="rank-cell">#${rank || index + 1}</td>
      <td>${scoreText(student.quiz)}</td>
      <td><div class="student-cell"><span class="student-mini-avatar">${escapeHtml(initials(student.full_name))}</span><span><strong>${escapeHtml(student.full_name)}</strong><small>${escapeHtml(student.username)}</small></span></div></td>
      <td>${scoreText(student.activity)}</td><td>${scoreText(student.midterm)}</td><td>${scoreText(student.final_exam)}</td>
      <td><span class="grade-number ${student.total >= 90 ? "grade-strong" : ""}">${scoreText(student.total)}</span></td>
      <td><span class="status-pill${statusClass}">${escapeHtml(student.status)}</span><small class="grade-note">${escapeHtml(student.remark)}</small></td>
      <td><div class="row-actions"><button class="row-action" type="button" title="Edit student" aria-label="Edit ${escapeHtml(student.full_name)}" data-student-action="edit" data-id="${student.id}">✎</button><button class="row-action" type="button" title="Edit grades" aria-label="Edit grades for ${escapeHtml(student.full_name)}" data-student-action="grades" data-id="${student.id}">⊞</button><button class="row-action delete" type="button" title="Delete student" aria-label="Delete ${escapeHtml(student.full_name)}" data-student-action="delete" data-id="${student.id}">⌫</button></div></td>
    </tr>`;
  }).join("");
  const empty = state.students.length === 0;
  $("#class-empty").classList.toggle("hidden", !empty);
  $("#class-table-body").closest(".table-wrap").classList.toggle("hidden", empty);
  $("#record-count").textContent = `${state.students.length} student${state.students.length === 1 ? "" : "s"}`;
  const top = state.students.slice(0, 5);
  $("#overview-table-body").innerHTML = top.map((student, index) => `<tr>
    <td class="rank-cell">#${index + 1}</td>
    <td><div class="student-cell"><span class="student-mini-avatar">${escapeHtml(initials(student.full_name))}</span><span><strong>${escapeHtml(student.full_name)}</strong><small>${escapeHtml(student.username)}</small></span></div></td>
    <td>${escapeHtml(student.section || "—")}</td><td>${scoreText(student.quiz)}</td><td>${scoreText(student.activity)}</td><td>${scoreText(student.midterm)}</td><td>${scoreText(student.final_exam)}</td>
    <td><span class="grade-number">${scoreText(student.total)}</span></td><td><span class="status-pill${student.status === "Failed" ? " failed" : ""}">${escapeHtml(student.status)}</span><small class="grade-note">${escapeHtml(student.remark)}</small></td></tr>`).join("");
  $("#overview-empty").classList.toggle("hidden", state.students.length > 0);
  $("#overview-table-body").closest(".table-wrap").classList.toggle("hidden", state.students.length === 0);
  const gradedStudents = state.students.filter((student) => student.total !== null);
  const average = gradedStudents.length ? gradedStudents.reduce((sum, student) => sum + student.total, 0) / gradedStudents.length : null;
  const passed = gradedStudents.filter((student) => student.total >= 75).length;
  $("#stat-students").textContent = state.students.length;
  $("#stat-average").textContent = average === null ? "—" : `${average.toFixed(2)}%`;
  $("#stat-passing").textContent = gradedStudents.length ? `${passed} / ${gradedStudents.length}` : "—";
  $("#stat-pass-foot").innerHTML = `<span class="stat-foot-label">${gradedStudents.length ? `${Math.round(passed / gradedStudents.length * 100)}% of graded students` : "No grades recorded yet"}</span>`;
  $("#stat-subjects").textContent = state.subjects.length;
  renderManagementStudents();
}

function filterStudents(students, search) {
  const query = search.trim().toLowerCase();
  return students.filter((student) => !query || `${student.full_name} ${student.username} ${student.section || ""}`.toLowerCase().includes(query));
}

function renderManagementStudents() {
  const query = $("#management-search").value.trim().toLowerCase();
  const students = state.students.filter((student) => !query || `${student.full_name} ${student.username} ${student.section || ""} ${student.email}`.toLowerCase().includes(query));
  $("#management-table-body").innerHTML = students.map((student) => `<tr><td><span class="grade-number">${escapeHtml(student.username)}</span></td><td><div class="student-cell"><span class="student-mini-avatar">${escapeHtml(initials(student.full_name))}</span><strong>${escapeHtml(student.full_name)}</strong></div></td><td>${escapeHtml(student.section || "—")}</td><td>${escapeHtml(student.email || "—")}</td><td>${escapeHtml(student.year_level || "—")}</td><td><div class="row-actions"><button class="row-action" title="Edit student" aria-label="Edit ${escapeHtml(student.full_name)}" data-student-action="edit" data-id="${student.id}">✎</button><button class="row-action delete" title="Delete student" aria-label="Delete ${escapeHtml(student.full_name)}" data-student-action="delete" data-id="${student.id}">⌫</button></div></td></tr>`).join("");
  $("#management-empty").classList.toggle("hidden", state.students.length > 0);
  $("#management-table-body").closest(".table-wrap").classList.toggle("hidden", state.students.length === 0);
}

function renderMetadata() {
  $("#section-list").innerHTML = state.sections.map((section) => `<li><span>${escapeHtml(section.name)}</span><span><button class="row-action" title="Rename section" aria-label="Rename ${escapeHtml(section.name)}" data-metadata-action="edit" data-kind="sections" data-id="${section.id}" data-name="${escapeHtml(section.name)}">✎</button><button class="row-action delete" title="Delete section" aria-label="Delete ${escapeHtml(section.name)}" data-metadata-action="delete" data-kind="sections" data-id="${section.id}">⌫</button></span></li>`).join("") || "<li><small>No sections added.</small></li>";
  $("#subject-list").innerHTML = state.subjects.map((subject) => `<li><span>${escapeHtml(subject.name)}</span><span><button class="row-action" title="Rename subject" aria-label="Rename ${escapeHtml(subject.name)}" data-metadata-action="edit" data-kind="subjects" data-id="${subject.id}" data-name="${escapeHtml(subject.name)}">✎</button><button class="row-action delete" title="Delete subject" aria-label="Delete ${escapeHtml(subject.name)}" data-metadata-action="delete" data-kind="subjects" data-id="${subject.id}">⌫</button></span></li>`).join("") || "<li><small>No subjects added.</small></li>";
}

function renderStudent(data) {
  const profile = data.profile;
  const averageText = data.average === null ? "—" : `${data.average.toFixed(2)}%`;
  const standing = data.performance?.status || "Not available";
  $("#student-average").textContent = averageText;
  $("#student-subject-count").textContent = data.grades.length;
  $("#student-standing").textContent = standing;
  $("#grades-average").textContent = averageText;
  $("#grades-performance").textContent = data.performance ? `${data.performance.status} · ${data.performance.remark}` : "Awaiting grades";
  const fields = [["Student ID", profile.username], ["Full name", profile.full_name], ["Section", profile.section || "Not assigned"], ["Year level", profile.year_level || "Not provided"], ["Email", profile.email || "Not provided"]];
  const profileHtml = fields.map(([label, value]) => `<div class="profile-field"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join("");
  $("#student-profile-summary").innerHTML = profileHtml;
  $("#student-profile-details").innerHTML = profileHtml;
  $("#student-grades-body").innerHTML = data.grades.map((grade) => `<tr><td><strong>${escapeHtml(grade.subject)}</strong></td><td>${scoreText(grade.quiz)}</td><td>${scoreText(grade.activity)}</td><td>${scoreText(grade.midterm)}</td><td>${scoreText(grade.final_exam)}</td><td><span class="grade-number">${grade.total.toFixed(2)}</span></td><td>${grade.equivalent}</td><td><span class="status-pill${grade.status === "Passed" ? "" : " failed"}">${escapeHtml(grade.status)}</span></td></tr>`).join("");
  $("#student-grades-empty").classList.toggle("hidden", data.grades.length > 0);
  $("#student-grades-body").closest(".table-wrap").classList.toggle("hidden", data.grades.length === 0);
}

function openStudentDialog(student = null) {
  state.editingStudent = student;
  const form = $("#student-form");
  form.reset();
  $("#student-dialog-title").textContent = student ? "Edit student" : "Add a student";
  $("#student-submit").textContent = student ? "Save changes" : "Add student";
  $("#student-grade-fields").classList.toggle("hidden", Boolean(student));
  $("#student-password").required = !student;
  $("#student-password").value = "";
  $("#student-password-label").textContent = student ? "New password (optional)" : "Temporary password";
  $("#student-password").placeholder = student ? "Leave blank to keep current password" : "At least 10 characters";
  fillSelect($("#student-section"), state.sections, "No section assigned", student?.section_id || "");
  fillSelect($("#student-subject"), state.subjects, "", state.activeSubjectId);
  if (student) {
    $("#student-full-name").value = student.full_name;
    $("#student-username").value = student.username;
    $("#student-email").value = student.email || "";
    $("#student-year").value = student.year_level || "";
  } else {
    ["student-quiz", "student-activity", "student-midterm", "student-final"].forEach((id) => { $("#" + id).value = "0"; });
  }
  $("#student-dialog").showModal();
}

async function editGrades(student) {
  state.editingGradeStudentId = student.id;
  $("#grade-dialog-title").textContent = `Update grades · ${student.full_name}`;
  fillSelect($("#grade-subject"), state.subjects, "", state.activeSubjectId);
  await loadGradeForSelectedSubject();
  $("#grade-dialog").showModal();
}

async function loadGradeForSelectedSubject() {
  const subjectId = $("#grade-subject").value;
  const response = await api(`/api/grades?student_id=${state.editingGradeStudentId}&subject_id=${encodeURIComponent(subjectId)}`);
  const grades = response.grades || { quiz: 0, activity: 0, midterm: 0, final_exam: 0 };
  $("#grade-quiz").value = grades.quiz;
  $("#grade-activity").value = grades.activity;
  $("#grade-midterm").value = grades.midterm;
  $("#grade-final").value = grades.final_exam;
}

function validateScores(fields) {
  for (const field of fields) {
    const input = $("#" + field);
    const value = Number(input.value);
    if (input.value === "" || !Number.isFinite(value) || value < 0 || value > 100) {
      input.setCustomValidity("Enter a score from 0 to 100.");
      input.reportValidity();
      input.setCustomValidity("");
      return false;
    }
  }
  return true;
}

async function handleStudentAction(action, id) {
  const student = state.students.find((item) => String(item.id) === String(id));
  if (!student) return;
  if (action === "edit") openStudentDialog(student);
  if (action === "grades") {
    try { await editGrades(student); } catch (error) { toast(error.message, true); }
  }
  if (action === "delete" && window.confirm(`Delete ${student.full_name}'s account and grade records? This cannot be undone.`)) {
    try {
      const result = await api(`/api/students/${id}`, { method: "DELETE" });
      toast(result.message);
      await loadStudents();
    } catch (error) { toast(error.message, true); }
  }
}

async function saveMetadata(kind, name) {
  try {
    const result = await api(`/api/${kind}`, { method: "POST", body: { name } });
    toast(result.message);
    await loadInstructorData();
  } catch (error) { toast(error.message, true); }
}

function closeMobileMenu() {
  $("#sidebar").classList.remove("open");
  $("#sidebar-backdrop").classList.remove("visible");
}

$("#enter-site").addEventListener("click", () => { showAuth(); $("#login-username").focus(); });
$("#back-home").addEventListener("click", (event) => { event.preventDefault(); showWelcome(); });
$("#show-login").addEventListener("click", showAuth);
$("#show-register").addEventListener("click", async () => {
  $("#login-form").classList.add("hidden");
  $("#register-form").classList.remove("hidden");
  $("#show-login").classList.remove("active");
  $("#show-register").classList.add("active");
  $("#show-login").setAttribute("aria-selected", "false");
  $("#show-register").setAttribute("aria-selected", "true");
  $("#auth-title").textContent = "Create your account";
  $("#auth-subtitle").textContent = "Set up an account to access the academic portal.";
  await loadAuthSections();
});

$("#register-role").addEventListener("change", (event) => {
  const student = event.target.value === "student";
  $("#student-registration-fields").classList.toggle("hidden", !student);
  $("#register-name").placeholder = student ? "Your full name" : "Instructor's full name";
  $("#register-username").placeholder = student ? "e.g. STU-2026-001" : "Choose an instructor username";
});

$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("button[type=submit]", event.currentTarget);
  button.disabled = true;
  try {
    const result = await api("/api/login", { method: "POST", body: { username: $("#login-username").value.trim(), password: $("#login-password").value } });
    $("#login-password").value = "";
    await showApp(result.user, result.csrf);
    toast("Signed in successfully.");
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
});

$("#register-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const payload = {
    role: data.get("role"),
    full_name: data.get("full_name").trim(),
    username: data.get("username").trim(),
    email: data.get("email").trim(),
    password: data.get("password"),
    section_id: data.get("role") === "student" ? (data.get("section_id") || null) : null,
  };
  const button = $("button[type=submit]", event.currentTarget);
  button.disabled = true;
  try {
    const result = await api("/api/register", { method: "POST", body: payload });
    toast(result.message);
    $("#login-username").value = payload.username;
    $("#login-password").value = "";
    showAuth();
    $("#login-password").focus();
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
});

$("#register-form").addEventListener("change", (event) => {
  if (event.target.name === "role") $("#register-name").required = event.target.value === "student";
});

$$("[data-password-toggle]").forEach((button) => button.addEventListener("click", () => {
  const input = $("#" + button.dataset.passwordToggle);
  input.type = input.type === "password" ? "text" : "password";
  button.textContent = input.type === "password" ? "Show" : "Hide";
}));

document.addEventListener("click", (event) => {
  const nav = event.target.closest("[data-nav]");
  if (nav) {
    event.preventDefault();
    navigate(nav.dataset.nav);
  }
  const action = event.target.closest("[data-action]");
  if (action?.dataset.action === "add-student") openStudentDialog();
  const studentAction = event.target.closest("[data-student-action]");
  if (studentAction) handleStudentAction(studentAction.dataset.studentAction, studentAction.dataset.id);
  const metadataAction = event.target.closest("[data-metadata-action]");
  if (metadataAction) {
    const { kind, id, name, metadataAction: selectedAction } = metadataAction.dataset;
    if (selectedAction === "edit") {
      const updatedName = window.prompt(`Rename ${kind === "sections" ? "section" : "subject"}:`, name);
      if (updatedName?.trim()) api(`/api/${kind}/${id}`, { method: "PUT", body: { name: updatedName.trim() } })
        .then((result) => { toast(result.message); return loadInstructorData(); })
        .catch((error) => toast(error.message, true));
    } else if (window.confirm(`Delete this ${kind === "sections" ? "section" : "subject"}? Linked grade records may also be removed.`)) {
      api(`/api/${kind}/${id}`, { method: "DELETE" })
        .then((result) => { toast(result.message); return loadInstructorData(); })
        .catch((error) => toast(error.message, true));
    }
  }
});

$("#record-subject").addEventListener("change", async (event) => {
  state.activeSubjectId = event.target.value;
  fillSelect($("#student-subject"), state.subjects, "", state.activeSubjectId);
  try { await loadStudents(); } catch (error) { toast(error.message, true); }
});
$("#record-search").addEventListener("input", renderStudents);
$("#management-search").addEventListener("input", renderManagementStudents);

$("#student-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const editing = state.editingStudent;
  if (!editing && !validateScores(["student-quiz", "student-activity", "student-midterm", "student-final"])) return;
  const form = new FormData(event.currentTarget);
  const payload = Object.fromEntries(form.entries());
  payload.full_name = payload.full_name.trim();
  payload.username = payload.username.trim();
  payload.section_id = payload.section_id || null;
  try {
    if (editing) {
      await api(`/api/students/${editing.id}`, { method: "PUT", body: payload });
      toast("Student information updated.");
    } else {
      payload.subject_id = Number(payload.subject_id);
      ["quiz", "activity", "midterm", "final_exam"].forEach((key) => { payload[key] = Number(payload[key]); });
      await api("/api/students", { method: "POST", body: payload });
      toast("Student account and grades added.");
    }
    $("#student-dialog").close();
    await loadStudents();
  } catch (error) { toast(error.message, true); }
});

$("#grade-subject").addEventListener("change", async () => {
  try { await loadGradeForSelectedSubject(); } catch (error) { toast(error.message, true); }
});
$("#grade-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!validateScores(["grade-quiz", "grade-activity", "grade-midterm", "grade-final"])) return;
  const payload = {
    student_id: state.editingGradeStudentId,
    subject_id: Number($("#grade-subject").value),
    quiz: Number($("#grade-quiz").value),
    activity: Number($("#grade-activity").value),
    midterm: Number($("#grade-midterm").value),
    final_exam: Number($("#grade-final").value),
  };
  try {
    const result = await api("/api/grades", { method: "POST", body: payload });
    $("#grade-dialog").close();
    toast(result.message);
    await loadStudents();
  } catch (error) { toast(error.message, true); }
});

$("#calculator-form").addEventListener("input", (event) => {
  if (event.target.matches("input[type=number]")) updateCalculator();
});
$("#calculator-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!validateScores(["calc-quiz", "calc-activity", "calc-midterm", "calc-final"])) return;
  updateCalculator();
});
function updateCalculator() {
  const name = $("#calc-name").value.trim();
  const rawScores = ["calc-quiz", "calc-activity", "calc-midterm", "calc-final"].map((id) => $("#" + id).value);
  const scores = rawScores.map(Number);
  if (rawScores.some((value) => value === "") || !scores.every((score) => Number.isFinite(score) && score >= 0 && score <= 100)) {
    $("#result-values").classList.add("hidden");
    $("#result-placeholder").textContent = "Enter four valid scores from 0 to 100 to see the weighted grade.";
    $("#result-placeholder").classList.remove("hidden");
    return;
  }
  const [quiz, activity, midterm, finalExam] = scores;
  const result = gradeDetails(quiz, activity, midterm, finalExam);
  $("#result-placeholder").classList.add("hidden");
  $("#result-values").classList.remove("hidden");
  $("#result-student-name").textContent = name || "Student grade preview";
  $("#result-total").textContent = `${result.total.toFixed(2)}%`;
  $("#result-equivalent").textContent = result.equivalent;
  $("#result-status").textContent = result.status;
  $("#result-remark").textContent = result.remark;
  $("#result-remark").classList.toggle("failed", result.status === "Failed");
}

$("#load-sample").addEventListener("click", async () => {
  try {
    const result = await api("/api/students/sample", { method: "POST", body: {} });
    toast(result.message);
    await loadStudents();
  } catch (error) { toast(error.message, true); }
});
$("#clear-records").addEventListener("click", async () => {
  if (!state.students.length) { toast("There are no student records to clear.", true); return; }
  if (!window.confirm("Clear all student accounts and grade records? This cannot be undone.")) return;
  try {
    const result = await api("/api/students", { method: "DELETE" });
    toast(result.message);
    await loadStudents();
  } catch (error) { toast(error.message, true); }
});
$("#section-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = $("#section-name");
  if (!input.value.trim()) return;
  saveMetadata("sections", input.value.trim()).then(() => { input.value = ""; });
});
$("#subject-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = $("#subject-name");
  if (!input.value.trim()) return;
  saveMetadata("subjects", input.value.trim()).then(() => { input.value = ""; });
});

async function logout() {
  try { await api("/api/logout", { method: "DELETE" }); }
  catch (error) { toast(`Could not confirm sign out: ${error.message}`, true); }
  state.user = null;
  state.profile = null;
  state.csrf = "";
  $("#login-form").reset();
  showAuth();
}
$("#logout-button").addEventListener("click", logout);
$("#header-logout").addEventListener("click", logout);

$("#menu-toggle").addEventListener("click", () => {
  $("#sidebar").classList.toggle("open");
  $("#sidebar-backdrop").classList.toggle("visible");
});
$("#sidebar-backdrop").addEventListener("click", closeMobileMenu);
$$(".close-dialog").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));
$$("dialog").forEach((dialog) => dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close();
}));

async function bootstrap() {
  try {
    const result = await api("/api/me");
    if (result.user) await showApp(result.user, result.csrf, result.profile);
    else showWelcome();
  } catch {
    showWelcome();
  }
}

bootstrap();
