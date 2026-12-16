const state = {
  user: null,
  records: [],
  sections: [],
  subjects: [],
  activeView: "overview",
  entityType: "sections",
  toastTimer: null
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      credentials: "same-origin",
      ...options,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers
      }
    });
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(
        `Cannot reach the grade-system server at ${window.location.origin}. ` +
        "Start it with run.bat, then reopen the website at that same address. " +
        "If the server is already running, check that the page and API use the same address."
      );
    }
    throw error;
  }
  const contentType = response.headers.get("content-type") || "";
  const responseText = await response.text();
  let data;
  try {
    data = JSON.parse(responseText);
  } catch {
    if (!contentType.toLowerCase().includes("application/json")) {
      const status = response.status ? ` (HTTP ${response.status})` : "";
      throw new Error(
        `The server returned an unreadable response${status}, not JSON. ` +
        "Check that the Python grade-system server is running from this project folder with run.bat."
      );
    }
    throw new Error("The server returned invalid JSON. Please try again or check the server logs.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("The server returned an invalid response. Please try again.");
  }
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function toast(message, type = "success") {
  const region = $("#toast-region");
  region.innerHTML = `<div class="toast toast-${type}"><span class="toast-mark">${type === "error" ? "!" : "✓"}</span><span>${escapeHtml(message)}</span><button aria-label="Dismiss notification">×</button></div>`;
  const item = $(".toast", region);
  $("button", item).addEventListener("click", () => item.remove());
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => item.remove(), 4800);
}

function showFormError(target, message = "") {
  const element = typeof target === "string" ? $(target) : target;
  element.textContent = message;
}

function setBusy(form, busy, label) {
  const button = $("button[type=submit]", form);
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.innerHTML;
    button.disabled = true;
    button.textContent = label;
  } else {
    button.disabled = false;
    if (button.dataset.originalText) {
      button.innerHTML = button.dataset.originalText;
      delete button.dataset.originalText;
    }
  }
}

function showWorkspace(view = "overview") {
  document.body.classList.remove("welcome-screen");
  $("#welcome-view").hidden = true;
  $("#workspace").hidden = false;
  goTo(view);
}

function goTo(view) {
  const allowed = ["overview", "calculator", "records", "instructor", "student"];
  state.activeView = allowed.includes(view) ? view : "overview";
  $$(".view", $("#workspace")).forEach(section => {
    section.hidden = section.id !== `${state.activeView}-view`;
  });
  $$(".nav-link").forEach(link => link.classList.toggle("active", link.dataset.view === state.activeView));
  const labels = {
    overview: "Overview",
    calculator: "Grade calculator",
    records: "Class records",
    instructor: "Instructor dashboard",
    student: "Student portal"
  };
  $("#page-title").textContent = labels[state.activeView];
  closeSidebar();
  if (state.activeView === "records" && state.user?.role === "instructor") refreshInstructorData();
  if (state.activeView === "instructor") {
    renderInstructorAccess();
    if (state.user?.role === "instructor") refreshInstructorData();
  }
  if (state.activeView === "student" && state.user?.role === "student") refreshStudentData();
}

function closeSidebar() {
  $("#sidebar").classList.remove("sidebar-open");
  $("#sidebar-scrim").classList.remove("visible");
}

function updateUserChrome() {
  const user = state.user;
  $("#user-label").textContent = user ? (user.role === "instructor" ? user.name : user.student.full_name) : "Guest";
  $("#user-avatar").textContent = user
    ? (user.role === "instructor" ? user.name : user.student.full_name).slice(0, 1).toUpperCase()
    : "N";
  $("#logout-button").classList.toggle("hidden", !user);
  $("#greeting-name").textContent = user
    ? (user.role === "student" ? user.student.full_name.split(" ")[0] : user.name)
    : "there";
}

function renderInstructorAccess() {
  const isInstructor = state.user?.role === "instructor";
  $("#instructor-login-card").hidden = isInstructor;
  $("#instructor-dashboard").hidden = !isInstructor;
  $("#records-locked").hidden = isInstructor;
  $("#records-content").hidden = !isInstructor;
  $$(".instructor-action").forEach(button => button.hidden = !isInstructor);
}

function renderStudentAccess() {
  const isStudent = state.user?.role === "student";
  $("#student-auth-wrap").hidden = isStudent;
  $("#student-dashboard").hidden = !isStudent;
}

function setStudentAuthMode(register) {
  $$(".auth-tab").forEach(tab =>
    tab.classList.toggle("active", tab.dataset.authMode === (register ? "register" : "login"))
  );
  $("#student-login-form").hidden = register;
  $("#student-register-form").hidden = !register;
  $("#student-auth-title").textContent = register ? "Join your student portal." : "Your progress, in view.";
  $("#student-auth-description").textContent = register
    ? "Create your own secure account. Your instructor can add your class grades."
    : "Sign in with your Student ID to view your grades and academic performance.";
  showFormError("#student-error");
  showFormError("#student-register-error");
}

function setAuthenticatedUser(user) {
  state.user = user;
  updateUserChrome();
  renderInstructorAccess();
  renderStudentAccess();
}

async function checkSession() {
  try {
    const data = await request("/api/session");
    if (data.authenticated && data.role === "instructor") {
      setAuthenticatedUser({ role: "instructor", name: data.name });
    } else if (data.authenticated && data.role === "student") {
      setAuthenticatedUser({ role: "student", student: data.student });
    }
    if (state.user) {
      showWorkspace(state.user.role === "instructor" ? "instructor" : "student");
    } else {
      loadPublicSections();
    }
  } catch (error) {
    toast(error.message, "error");
  }
}

async function loadPublicSections() {
  try {
    const data = await request("/api/public-sections");
    fillSections(data.sections);
  } catch (error) {
    toast(error.message, "error");
  }
}

function fillSections(sections = state.sections) {
  const options = sections.map(section =>
    `<option value="${section.id}">${escapeHtml(section.name)}</option>`
  ).join("");
  $("#student-section").innerHTML = `<option value="">No section assigned</option>${options}`;
  $("#register-section").innerHTML = `<option value="">No section assigned</option>${options}`;
}

function fillSubjects() {
  const current = $("#subject-filter").value;
  const options = state.subjects.map(subject =>
    `<option value="${subject.id}">${escapeHtml(subject.code)} — ${escapeHtml(subject.name)}</option>`
  ).join("");
  $("#subject-filter").innerHTML = `<option value="all">All subjects</option>${options}`;
  if ([...$("#subject-filter").options].some(option => option.value === current)) {
    $("#subject-filter").value = current;
  }
  $("#grade-subject").innerHTML = state.subjects.map(subject =>
    `<option value="${subject.id}">${escapeHtml(subject.code)} — ${escapeHtml(subject.name)}</option>`
  ).join("");
}

function fillSectionFilter() {
  const current = $("#section-filter").value;
  $("#section-filter").innerHTML = `<option value="all">All sections</option>${state.sections.map(section =>
    `<option value="${section.id}">${escapeHtml(section.name)}</option>`
  ).join("")}`;
  if ([...$("#section-filter").options].some(option => option.value === current)) {
    $("#section-filter").value = current;
  }
  fillSections();
}

async function refreshInstructorData() {
  if (state.user?.role !== "instructor") return;
  try {
    const [meta, records] = await Promise.all([
      request("/api/meta"),
      request("/api/records")
    ]);
    state.sections = meta.sections;
    state.subjects = meta.subjects;
    state.records = records.records;
    fillSubjects();
    fillSectionFilter();
    renderRecords();
    renderStatistics();
    renderEntityList();
  } catch (error) {
    toast(error.message, "error");
  }
}

function activeRecords() {
  const query = $("#record-search").value.trim().toLocaleLowerCase();
  const subjectFilter = $("#subject-filter").value;
  const sectionFilter = $("#section-filter").value;
  const direction = $("#sort-filter").value === "asc" ? 1 : -1;
  return state.records
    .filter(student => sectionFilter === "all" || String(student.section_id ?? "") === sectionFilter)
    .filter(student => !query ||
      student.full_name.toLocaleLowerCase().includes(query) ||
      student.student_id.toLocaleLowerCase().includes(query) ||
      student.email.toLocaleLowerCase().includes(query))
    .map(student => ({
      ...student,
      visibleGrades: subjectFilter === "all"
        ? student.grades
        : student.grades.filter(grade => String(grade.subject_id) === subjectFilter)
    }))
    .sort((a, b) => {
      const aTotal = a.visibleGrades.length ? Math.max(...a.visibleGrades.map(grade => grade.total)) : null;
      const bTotal = b.visibleGrades.length ? Math.max(...b.visibleGrades.map(grade => grade.total)) : null;
      if (aTotal === null && bTotal === null) return a.full_name.localeCompare(b.full_name);
      if (aTotal === null) return 1;
      if (bTotal === null) return -1;
      return (aTotal - bTotal) * direction || a.full_name.localeCompare(b.full_name);
    });
}

function formatScore(value) {
  return value == null ? "—" : Number(value).toFixed(2).replace(/\.?0+$/, "");
}

function renderRecords() {
  if (state.user?.role !== "instructor") return;
  const records = activeRecords();
  const hasSubjectFilter = $("#subject-filter").value !== "all";
  const tbody = $("#records-body");
  let rank = 0;
  tbody.innerHTML = records.map(student => {
    let grade = student.visibleGrades[0];
    if (!hasSubjectFilter && student.visibleGrades.length > 1) {
      const count = student.visibleGrades.length;
      const mean = key => student.visibleGrades.reduce((sum, item) => sum + item[key], 0) / count;
      const total = roundGrade(mean("total"));
      grade = {
        quiz_average: mean("quiz_average"),
        activity_average: mean("activity_average"),
        midterm: mean("midterm"),
        final: mean("final"),
        total,
        equivalent: gradeEquivalent(total),
        status: total >= 75 ? "Passed" : "Failed",
        remark: gradeRemark(total),
        subject_id: ""
      };
    }
    if (grade) rank += 1;
    const remark = grade
      ? `<span class="remark-pill ${grade.status === "Passed" ? "remark-pass" : "remark-fail"}">${escapeHtml(grade.status)}</span><small class="remark-caption">${escapeHtml(grade.remark)}</small>`
      : `<span class="remark-pill remark-pending">Not graded</span>`;
    return `<tr>
      <td class="rank-cell">${grade ? String(rank).padStart(2, "0") : "—"}</td>
      <td>${grade ? formatScore(grade.quiz_average) : "—"}</td>
      <td><div class="student-cell"><span class="student-initial">${escapeHtml(student.full_name.slice(0, 1).toUpperCase())}</span><span><strong>${escapeHtml(student.full_name)}</strong><small>${escapeHtml(student.student_id)}</small></span></div></td>
      <td>${grade ? formatScore(grade.activity_average) : "—"}</td>
      <td>${grade ? formatScore(grade.midterm) : "—"}</td>
      <td>${grade ? formatScore(grade.final) : "—"}</td>
      <td>${grade ? `<span class="total-score">${formatScore(grade.total)}</span><small class="equivalent-caption">Grade ${escapeHtml(grade.equivalent)}</small>` : "—"}</td>
      <td>${remark}</td>
      <td><div class="row-actions"><button class="row-button grade-button" data-action="edit-grade" data-id="${student.id}" data-subject="${grade?.subject_id ?? ""}" title="Add or edit grades" aria-label="Add or edit grades for ${escapeHtml(student.full_name)}">Grade</button><button class="row-button" data-action="edit-student" data-id="${student.id}" title="Edit student account" aria-label="Edit ${escapeHtml(student.full_name)}">Edit</button><button class="row-button row-delete" data-action="delete-student" data-id="${student.id}" title="Delete student account" aria-label="Delete ${escapeHtml(student.full_name)}">×</button></div></td>
    </tr>`;
  }).join("");
  $("#records-empty").hidden = records.length > 0;
  $("#record-count").textContent = `${records.length} student${records.length === 1 ? "" : "s"}`;
  $("#records-body").closest(".table-scroll").classList.toggle("table-empty", records.length === 0);
}

function renderStatistics() {
  const grades = state.records.flatMap(student => student.grades);
  const passing = grades.filter(grade => grade.status === "Passed").length;
  const values = {
    "stat-students": state.records.length,
    "stat-passing": passing,
    "stat-pass-rate": grades.length ? `${Math.round(passing / grades.length * 100)}% pass rate` : "No grades entered",
    "stat-subjects": state.subjects.length,
    "stat-graded": grades.length,
    "instructor-stat-students": state.records.length,
    "instructor-stat-passing": passing,
    "instructor-stat-subjects": state.subjects.length,
    "instructor-stat-sections": state.sections.length
  };
  Object.entries(values).forEach(([id, value]) => {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
  });
}

function gradeEquivalent(total) {
  const bands = [[97, "1.00"], [94, "1.25"], [91, "1.50"], [88, "1.75"], [85, "2.00"], [82, "2.25"], [79, "2.50"], [76, "2.75"], [75, "3.00"]];
  return bands.find(([cutoff]) => total >= cutoff)?.[1] || "5.00";
}

function roundGrade(value) {
  return Math.round((value + Number.EPSILON * Math.abs(value)) * 100) / 100;
}

function gradeRemark(total) {
  if (total >= 95) return "Outstanding";
  if (total >= 90) return "Excellent";
  if (total >= 85) return "Very Good";
  if (total >= 80) return "Good";
  if (total >= 75) return "Satisfactory";
  return "Failed";
}

function averageInput(value, label) {
  const pieces = value.split(",").map(piece => piece.trim());
  if (!pieces.length || pieces.some(piece => piece === "")) {
    throw new Error(`${label} must be comma-separated scores from 0 to 100.`);
  }
  const scores = pieces.map(Number);
  if (scores.some(score => !Number.isFinite(score) || score < 0 || score > 100)) {
    throw new Error(`Every ${label.toLowerCase()} score must be between 0 and 100.`);
  }
  return scores.reduce((sum, score) => sum + score, 0) / scores.length;
}

function calculateGrade(quizzes, activities, midterm, finalExam) {
  const quizAverage = averageInput(quizzes, "Quiz scores");
  const activityAverage = averageInput(activities, "Activity scores");
  const mid = Number(midterm);
  const final = Number(finalExam);
  if (!Number.isFinite(mid) || mid < 0 || mid > 100) throw new Error("Midterm exam must be between 0 and 100.");
  if (!Number.isFinite(final) || final < 0 || final > 100) throw new Error("Final exam must be between 0 and 100.");
  const total = roundGrade(quizAverage * 0.2 + activityAverage * 0.2 + mid * 0.3 + final * 0.3);
  return {
    quizAverage,
    activityAverage,
    midterm: mid,
    final,
    total,
    equivalent: gradeEquivalent(total),
    status: total >= 75 ? "Passed" : "Failed",
    remark: gradeRemark(total)
  };
}

function displayCalculatorResult(result, name = "") {
  const host = $("#calculator-result");
  const passed = result.status === "Passed";
  host.innerHTML = `<div class="result-live"><div class="result-topline"><span class="result-label">WEIGHTED FINAL GRADE</span><span class="result-status ${passed ? "status-pass" : "status-fail"}"><i></i>${result.status}</span></div><div class="result-total">${formatScore(result.total)}<span>/ 100</span></div><div class="result-student">${name ? escapeHtml(name) : "Your calculated result"}</div><div class="result-details"><div><span>Grade equivalent</span><strong>${result.equivalent}</strong></div><div><span>Student remark</span><strong>${result.remark}</strong></div></div><div class="result-breakdown"><h3>Weighted breakdown</h3><div><span>Quiz average <small>× 20%</small></span><strong>${formatScore(result.quizAverage)} <small>→ ${formatScore(result.quizAverage * 0.2)}</small></strong></div><div><span>Activity average <small>× 20%</small></span><strong>${formatScore(result.activityAverage)} <small>→ ${formatScore(result.activityAverage * 0.2)}</small></strong></div><div><span>Midterm exam <small>× 30%</small></span><strong>${formatScore(result.midterm)} <small>→ ${formatScore(result.midterm * 0.3)}</small></strong></div><div><span>Final exam <small>× 30%</small></span><strong>${formatScore(result.final)} <small>→ ${formatScore(result.final * 0.3)}</small></strong></div></div><div class="result-message ${passed ? "message-pass" : "message-fail"}"><span>${passed ? "✓" : "!"}</span>${passed ? "You have met the passing mark. Keep up the good work!" : "This grade is below the 75% passing mark. Consider speaking with your instructor."}</div></div>`;
}

async function refreshStudentData() {
  if (state.user?.role !== "student") return;
  try {
    const data = await request("/api/student/grades");
    const student = data.student;
    const grades = data.grades;
    $("#student-profile").innerHTML = `<div class="student-profile-card"><span class="profile-avatar">${escapeHtml(student.full_name.slice(0, 1).toUpperCase())}</span><div class="profile-main"><span class="eyebrow">MY STUDENT PROFILE</span><h2>${escapeHtml(student.full_name)}</h2><p>${escapeHtml(student.student_id)} <span>·</span> ${escapeHtml(student.course)}</p></div><div class="profile-meta"><span>EMAIL ADDRESS</span><strong>${escapeHtml(student.email)}</strong></div><div class="profile-meta"><span>SECTION</span><strong>${escapeHtml(student.section_name || "Not assigned")}</strong></div></div>`;
    const graded = grades;
    const average = graded.length ? graded.reduce((sum, grade) => sum + grade.total, 0) / graded.length : null;
    const standing = average == null ? "Awaiting grades" : average >= 90 ? "Excellent" : average >= 85 ? "Very good" : average >= 75 ? "Satisfactory" : "Needs support";
    $("#student-stat-subjects").textContent = graded.length;
    $("#student-stat-average").textContent = average == null ? "—" : average.toFixed(2);
    $("#student-stat-standing").textContent = standing;
    $("#student-stat-remark").textContent = average == null ? "Your record will appear here" : `${graded.filter(grade => grade.status === "Passed").length} of ${graded.length} subjects passed`;
    $("#student-grades-body").innerHTML = grades.map(grade => `<tr><td><div class="subject-cell"><strong>${escapeHtml(grade.subject_code)}</strong><small>${escapeHtml(grade.subject_name)}</small></div></td><td>${formatScore(grade.quiz_average)}</td><td>${formatScore(grade.activity_average)}</td><td>${formatScore(grade.midterm)}</td><td>${formatScore(grade.final)}</td><td><span class="total-score">${formatScore(grade.total)}</span></td><td>${escapeHtml(grade.equivalent)}</td><td><span class="remark-pill ${grade.status === "Passed" ? "remark-pass" : "remark-fail"}">${escapeHtml(grade.status)}</span><small class="remark-caption">${escapeHtml(grade.remark)}</small></td></tr>`).join("");
    $("#student-grades-empty").hidden = grades.length > 0;
  } catch (error) {
    toast(error.message, "error");
  }
}

function openStudentDialog(student = null) {
  const form = $("#student-form");
  form.reset();
  showFormError("#student-form-error");
  fillSections();
  const edit = Boolean(student);
  $("#student-dialog-title").textContent = edit ? "Edit student account" : "Add student account";
  $("#student-save-button").textContent = edit ? "Save changes" : "Add student";
  $("#student-password-field").hidden = false;
  $("span", $("#student-password-field")).innerHTML = edit
    ? 'New password <em>(optional; leave blank to keep current)</em>'
    : 'Initial password <em>(8 characters minimum)</em>';
  form.elements.student_pk.value = student?.id || "";
  if (student) {
    form.elements.full_name.value = student.full_name;
    form.elements.student_id.value = student.student_id;
    form.elements.email.value = student.email;
    form.elements.course.value = student.course;
    form.elements.section_id.value = student.section_id || "";
    form.elements.password.required = false;
    form.elements.password.value = "";
  } else {
    form.elements.password.required = true;
  }
  $("#student-dialog").showModal();
}

function openGradeDialog(student, existingGrade = null) {
  const form = $("#grade-form");
  form.reset();
  showFormError("#grade-form-error");
  fillSubjects();
  form.elements.student_pk.value = student.id;
  $("#grade-dialog-title").textContent = `Grades · ${student.full_name}`;
  $("#grade-preview").textContent = "Weighted total will appear here after you enter complete scores.";
  if (existingGrade) {
    form.elements.subject_id.value = existingGrade.subject_id;
    form.elements.quizzes.value = existingGrade.quiz_scores.join(", ");
    form.elements.activities.value = existingGrade.activity_scores.join(", ");
    form.elements.midterm.value = existingGrade.midterm;
    form.elements.final.value = existingGrade.final;
  }
  $("#grade-dialog").showModal();
}

function renderEntityList() {
  const type = state.entityType;
  const rows = type === "sections" ? state.sections : state.subjects;
  $("#entity-list").innerHTML = rows.length ? rows.map(item => {
    const title = type === "sections" ? item.name : `${item.code} — ${item.name}`;
    return `<div class="entity-row"><span><strong>${escapeHtml(title)}</strong></span><span class="entity-actions"><button class="row-button" data-action="edit-entity" data-type="${type}" data-id="${item.id}" aria-label="Edit ${escapeHtml(title)}">Edit</button><button class="row-button row-delete" data-action="delete-entity" data-type="${type}" data-id="${item.id}" aria-label="Delete ${escapeHtml(title)}">×</button></span></div>`;
  }).join("") : `<div class="entity-empty">No ${type} yet. Add one above.</div>`;
}

function setEntityType(type) {
  state.entityType = type;
  $("#entity-form").elements.entity_type.value = type;
  $$(".entity-tab").forEach(tab => tab.classList.toggle("active", tab.dataset.entityType === type));
  const subjectMode = type === "subjects";
  $(".subject-code-field").hidden = !subjectMode;
  $("#entity-label").textContent = subjectMode ? "Subject name" : "Section name";
  $("#entity-form").elements.entity_name.placeholder = subjectMode ? "e.g. Data Structures" : "e.g. BSIT 2A";
  renderEntityList();
  showFormError("#entity-error");
}

async function saveStudent(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const edit = Boolean(form.elements.student_pk.value);
  const body = Object.fromEntries(new FormData(form).entries());
  delete body.student_pk;
  try {
    setBusy(form, true, edit ? "Saving…" : "Adding…");
    await request(edit ? `/api/students/${form.elements.student_pk.value}` : "/api/students", {
      method: edit ? "PUT" : "POST",
      body: JSON.stringify(body)
    });
    $("#student-dialog").close();
    toast(edit ? "Student account updated." : "Student account added.");
    await refreshInstructorData();
  } catch (error) {
    showFormError("#student-form-error", error.message);
  } finally {
    setBusy(form, false);
  }
}

async function saveGrade(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const body = Object.fromEntries(new FormData(form).entries());
  body.student_pk = Number(body.student_pk);
  body.subject_id = Number(body.subject_id);
  try {
    const result = calculateGrade(body.quizzes, body.activities, body.midterm, body.final);
    $("#grade-preview").textContent = `Weighted total: ${formatScore(result.total)} / 100 · Grade ${result.equivalent} · ${result.status}`;
  } catch (error) {
    return showFormError("#grade-form-error", error.message);
  }
  try {
    setBusy(form, true, "Saving…");
    await request("/api/grades", { method: "POST", body: JSON.stringify(body) });
    $("#grade-dialog").close();
    toast("Subject grades saved and recalculated.");
    await refreshInstructorData();
  } catch (error) {
    showFormError("#grade-form-error", error.message);
  } finally {
    setBusy(form, false);
  }
}

async function saveEntity(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const type = form.elements.entity_type.value;
  const path = type === "sections" ? "/api/sections" : "/api/subjects";
  const body = { name: form.elements.entity_name.value.trim() };
  if (type === "subjects") body.code = form.elements.entity_code.value.trim();
  try {
    setBusy(form, true, "Adding…");
    await request(path, { method: "POST", body: JSON.stringify(body) });
    form.elements.entity_name.value = "";
    form.elements.entity_code.value = "";
    showFormError("#entity-error");
    await refreshInstructorData();
    toast(type === "sections" ? "Section added." : "Subject added.");
  } catch (error) {
    showFormError("#entity-error", error.message);
  } finally {
    setBusy(form, false);
  }
}

async function submitLogin(form, endpoint, errorSelector, destination) {
  const body = Object.fromEntries(new FormData(form).entries());
  try {
    setBusy(form, true, "Signing in…");
    const result = await request(endpoint, { method: "POST", body: JSON.stringify(body) });
    const expectedRole = destination === "instructor" ? "instructor" : "student";
    if (result.role !== expectedRole || (expectedRole === "student" && !result.student)) {
      throw new Error("The server response did not include a valid account. Please try again.");
    }
    setAuthenticatedUser(result.role === "instructor"
      ? { role: "instructor", name: result.name }
      : { role: "student", student: result.student });
    form.reset();
    showFormError(errorSelector);
    showWorkspace(destination);
    toast(result.role === "instructor" ? "Signed in to the instructor dashboard." : "Welcome to your student portal.");
  } catch (error) {
    showFormError(errorSelector, error.message);
  } finally {
    setBusy(form, false);
  }
}

async function submitRegistration(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const body = Object.fromEntries(new FormData(form).entries());
  if (body.password !== body.confirm_password) {
    return showFormError("#student-register-error", "The passwords do not match.");
  }
  delete body.confirm_password;
  try {
    setBusy(form, true, "Creating account…");
    const result = await request("/api/register", { method: "POST", body: JSON.stringify(body) });
    if (result.role !== "student" || !result.student) {
      throw new Error("The server response did not include a valid student account. Please try again.");
    }
    setAuthenticatedUser({ role: "student", student: result.student });
    form.reset();
    showFormError("#student-register-error");
    showWorkspace("student");
    toast("Student account created. Welcome to the portal.");
  } catch (error) {
    showFormError("#student-register-error", error.message);
  } finally {
    setBusy(form, false);
  }
}

async function signOut() {
  try {
    await request("/api/logout", { method: "POST", body: "{}" });
    state.user = null;
    state.records = [];
    updateUserChrome();
    renderInstructorAccess();
    renderStudentAccess();
    setStudentAuthMode(false);
    showWorkspace("overview");
    await loadPublicSections();
    toast("You have signed out.");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function handleAction(action, button) {
  const id = Number(button.dataset.id);
  const student = state.records.find(record => record.id === id);
  if (action === "add-student") return openStudentDialog();
  if (action === "edit-student" && student) return openStudentDialog(student);
  if (action === "edit-grade" && student) {
    const existing = student.grades.find(grade => String(grade.subject_id) === button.dataset.subject)
      || (button.dataset.subject ? null : student.grades[0]);
    return openGradeDialog(student, existing);
  }
  if (action === "delete-student" && student) {
    if (!confirm(`Delete ${student.full_name} (${student.student_id}) and all of their subject grades? This cannot be undone.`)) return;
    try {
      await request(`/api/students/${id}`, { method: "DELETE" });
      toast("Student account and associated grades deleted.");
      await refreshInstructorData();
    } catch (error) {
      toast(error.message, "error");
    }
  }
  if (action === "manage-entities") {
    if (state.user?.role !== "instructor") return goTo("instructor");
    await refreshInstructorData();
    setEntityType("sections");
    $("#entities-dialog").showModal();
  }
  if (action === "clear-records") {
    if (!confirm("Clear all subject grade records? Student accounts and profiles will be kept. This cannot be undone.")) return;
    try {
      await request("/api/grades", { method: "DELETE" });
      toast("All grade records have been cleared. Student accounts were kept.");
      await refreshInstructorData();
    } catch (error) {
      toast(error.message, "error");
    }
  }
  if (action === "load-sample") {
    if (!confirm("Add the university demonstration class and four sample student records to the current gradebook? Existing records will be kept.")) return;
    try {
      const result = await request("/api/sample", { method: "POST", body: "{}" });
      toast(result.message);
      await refreshInstructorData();
    } catch (error) {
      toast(error.message, "error");
    }
  }
  if (action === "edit-entity" || action === "delete-entity") {
    const type = button.dataset.type;
    const collection = type === "sections" ? state.sections : state.subjects;
    const entity = collection.find(item => item.id === id);
    if (!entity) return;
    const path = `/api/${type}/${id}`;
    if (action === "delete-entity") {
      const warning = type === "subjects"
        ? `Delete ${entity.code} — ${entity.name} and all of its grades?`
        : `Delete section ${entity.name}? Students in this section will become unassigned.`;
      if (!confirm(`${warning} This cannot be undone.`)) return;
      try {
        await request(path, { method: "DELETE" });
        toast(type === "sections" ? "Section deleted." : "Subject and its grades deleted.");
        await refreshInstructorData();
      } catch (error) {
        toast(error.message, "error");
      }
    } else {
      const name = prompt(type === "sections" ? "Update section name:" : "Update subject name:", entity.name);
      if (name === null) return;
      const body = { name: name.trim() };
      if (type === "subjects") {
        const code = prompt("Update subject code:", entity.code);
        if (code === null) return;
        body.code = code.trim();
      }
      try {
        await request(path, { method: "PUT", body: JSON.stringify(body) });
        toast(type === "sections" ? "Section updated." : "Subject updated.");
        await refreshInstructorData();
      } catch (error) {
        toast(error.message, "error");
      }
    }
  }
}

$("#enter-button").addEventListener("click", () => showWorkspace("overview"));
$$("[data-view]").forEach(button => button.addEventListener("click", () => {
  showWorkspace(button.dataset.view);
}));
$$("[data-go]").forEach(button => button.addEventListener("click", () => {
  showWorkspace(button.dataset.go);
}));
document.addEventListener("click", event => {
  const actionButton = event.target.closest("[data-action]");
  if (actionButton) handleAction(actionButton.dataset.action, actionButton);
  if (event.target.matches("[data-close-dialog]")) event.target.closest("dialog").close();
});

$("#menu-button").addEventListener("click", () => {
  $("#sidebar").classList.toggle("sidebar-open");
  $("#sidebar-scrim").classList.toggle("visible");
});
$("#sidebar-scrim").addEventListener("click", closeSidebar);
$("#logout-button").addEventListener("click", signOut);

$("#calculator-form").addEventListener("submit", event => {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    const result = calculateGrade(form.elements.quizzes.value, form.elements.activities.value, form.elements.midterm.value, form.elements.final.value);
    displayCalculatorResult(result, form.elements.name.value.trim());
  } catch (error) {
    const field = /Quiz/.test(error.message) ? form.elements.quizzes : /Activity/.test(error.message) ? form.elements.activities : /Midterm/.test(error.message) ? form.elements.midterm : form.elements.final;
    field.setCustomValidity(error.message);
    field.reportValidity();
    field.addEventListener("input", () => field.setCustomValidity(""), { once: true });
  }
});
$("#calculator-reset").addEventListener("click", () => {
  $("#calculator-result").innerHTML = `<div class="result-empty"><span class="result-empty-icon">↗</span><h2>Your result will appear here</h2><p>Enter all four grade components to calculate your weighted total and academic standing.</p><div class="weight-list"><span>Quizzes <b>20%</b></span><span>Activities <b>20%</b></span><span>Midterm exam <b>30%</b></span><span>Final exam <b>30%</b></span></div></div>`;
});

$("#instructor-login-form").addEventListener("submit", event => {
  event.preventDefault();
  submitLogin(event.currentTarget, "/api/login/instructor", "#instructor-error", "instructor");
});
$("#student-login-form").addEventListener("submit", event => {
  event.preventDefault();
  submitLogin(event.currentTarget, "/api/login/student", "#student-error", "student");
});
$("#student-register-form").addEventListener("submit", submitRegistration);
$("#student-form").addEventListener("submit", saveStudent);
$("#grade-form").addEventListener("submit", saveGrade);
$("#entity-form").addEventListener("submit", saveEntity);
$("#grade-form").addEventListener("input", () => {
  const form = $("#grade-form");
  if ([form.elements.quizzes.value, form.elements.activities.value, form.elements.midterm.value, form.elements.final.value].some(value => value.trim() === "")) {
    $("#grade-preview").textContent = "Weighted total will appear here after you enter complete scores.";
    return;
  }
  try {
    const result = calculateGrade(form.elements.quizzes.value, form.elements.activities.value, form.elements.midterm.value, form.elements.final.value);
    $("#grade-preview").textContent = `Weighted total: ${formatScore(result.total)} / 100 · Grade ${result.equivalent} · ${result.status}`;
    showFormError("#grade-form-error");
  } catch {
    $("#grade-preview").textContent = "Weighted total will appear here after you enter complete scores.";
  }
});

$$("[data-auth-mode]").forEach(tab => tab.addEventListener("click", () => {
  setStudentAuthMode(tab.dataset.authMode === "register");
}));

$$("[data-entity-type]").forEach(tab => tab.addEventListener("click", () => setEntityType(tab.dataset.entityType)));
$("#record-search").addEventListener("input", renderRecords);
$("#subject-filter").addEventListener("change", renderRecords);
$("#section-filter").addEventListener("change", renderRecords);
$("#sort-filter").addEventListener("change", renderRecords);

$("#student-dialog").addEventListener("close", () => {
  $("#student-form").elements.password.required = true;
});

document.body.classList.add("welcome-screen");
updateUserChrome();
checkSession();