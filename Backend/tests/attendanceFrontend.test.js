const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const frontendPath = path.resolve(__dirname, "..", "..", "Frontend", "index.html");

const studentProfile = ({
    profileId = "b".repeat(24),
    userId = "a".repeat(24),
    name = "Student One",
    email = "student@example.test",
    studentId = "s-1",
    program = "IT",
    isActive = true
} = {}) => ({
    _id: profileId,
    user: { _id: userId, name, email, role: "student", isActive },
    studentId,
    program,
    isActive
});

const jsonResponse = (payload, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    async json() {
        return payload;
    }
});

async function createFrontendContext(fetchImpl) {
    const app = { innerHTML: "" };
    const sessionValues = new Map();
    const context = {
        console,
        setTimeout,
        clearTimeout,
        document: {
            querySelector(selector) {
                return selector === "#app" ? app : null;
            },
            querySelectorAll() {
                return [];
            },
            createElement() {
                return { className: "", textContent: "", remove() {} };
            },
            body: { appendChild() {} }
        },
        window: {
            storage: {
                async get() {
                    return null;
                },
                async set() {}
            }
        },
        sessionStorage: {
            getItem(key) {
                return sessionValues.get(key) || null;
            },
            setItem(key, value) {
                sessionValues.set(key, value);
            },
            removeItem(key) {
                sessionValues.delete(key);
            }
        },
        fetch: fetchImpl
    };

    vm.createContext(context);
    const source = fs.readFileSync(frontendPath, "utf8");
    const scriptStart = source.indexOf("<script>");
    const scriptEnd = source.indexOf("</script>", scriptStart);
    vm.runInContext(source.slice(scriptStart + "<script>".length, scriptEnd), context);
    await new Promise(resolve => setImmediate(resolve));
    context.sessionStorage.setItem("token", "test-token");
    return context;
}

test("active dashboard maps API attendance and counts only approved hours", async () => {
    const source = fs.readFileSync(frontendPath, "utf8");
    const scriptStart = source.indexOf("<script>");
    const scriptEnd = source.indexOf("</script>", scriptStart);
    assert.notEqual(scriptStart, -1, "active inline script should exist");
    assert.notEqual(scriptEnd, -1, "active inline script should close");

    const studentUserId = "a".repeat(24);
    const requests = [];
    const app = { innerHTML: "" };
    const context = {
        console,
        setTimeout,
        clearTimeout,
        document: {
            querySelector(selector) {
                return selector === "#app" ? app : null;
            },
            querySelectorAll() {
                return [];
            },
            createElement() {
                return { className: "", textContent: "", remove() {} };
            },
            body: { appendChild() {} }
        },
        window: {
            storage: {
                async get() {
                    return null;
                },
                async set() {}
            }
        },
        sessionStorage: {
            getItem() {
                return null;
            },
            setItem() {},
            removeItem() {}
        },
        fetch: async (url) => {
            requests.push(url);
            const payload = url.endsWith("/students")
                ? [{
                    _id: "b".repeat(24),
                    user: {
                        _id: studentUserId,
                        name: "Student One",
                        email: "student@example.test",
                        isActive: true
                    },
                    studentId: "s-1",
                    program: "IT",
                    isActive: true
                }]
                : [
                    {
                        _id: "c".repeat(24),
                        student: { user: { _id: studentUserId } },
                        date: "2026-11-26",
                        timeIn: "08:00",
                        timeOut: "17:00",
                        task: "Approved shift",
                        status: "approved"
                    },
                    {
                        _id: "d".repeat(24),
                        student: { user: { _id: studentUserId } },
                        date: "2026-11-27",
                        timeIn: "08:00",
                        timeOut: "12:00",
                        task: "Pending shift",
                        status: "pending"
                    }
                ];

            return {
                ok: true,
                status: 200,
                async json() {
                    return payload;
                }
            };
        }
    };

    vm.createContext(context);
    vm.runInContext(source.slice(scriptStart + "<script>".length, scriptEnd), context);
    await new Promise((resolve) => setImmediate(resolve));

    const teacher = context.setAuthenticatedUser({
        id: "e".repeat(24),
        name: "Teacher",
        email: "teacher@example.test",
        role: "teacher"
    });
    await context.loadTeacherStudentRoster();
    await context.loadAttendanceData(teacher);

    assert.equal(context.allStudents().length, 1);
    assert.equal(context.totalApprovedHours(studentUserId), 9);
    assert.equal(context.pendingDtrCount(), 1);
    assert.deepEqual(requests.map((url) => new URL(url, "http://127.0.0.1:5500").pathname), [
        "/api/students",
        "/api/attendance"
    ]);
});

test("student placement view distinguishes no placement, API errors, and inactive companies", async () => {
    const source = fs.readFileSync(frontendPath, "utf8");
    const scriptStart = source.indexOf("<script>");
    const scriptEnd = source.indexOf("</script>", scriptStart);
    const app = { innerHTML: "" };
    let responsePayload = null;
    let requestError = false;
    const context = {
        console,
        setTimeout,
        clearTimeout,
        document: {
            querySelector(selector) {
                return selector === "#app" ? app : null;
            },
            querySelectorAll() {
                return [];
            },
            createElement() {
                return { className: "", textContent: "", remove() {} };
            },
            body: { appendChild() {} }
        },
        window: {
            storage: {
                async get() {
                    return null;
                },
                async set() {}
            }
        },
        sessionStorage: {
            getItem() {
                return null;
            },
            setItem() {},
            removeItem() {}
        },
        fetch: async () => {
            if (requestError) throw new Error("Placement service unavailable.");
            return {
                ok: true,
                status: 200,
                async json() {
                    return responsePayload;
                }
            };
        }
    };

    vm.createContext(context);
    vm.runInContext(source.slice(scriptStart + "<script>".length, scriptEnd), context);
    await new Promise(resolve => setImmediate(resolve));
    const student = context.setAuthenticatedUser({
        id: "a".repeat(24),
        name: "Student One",
        email: "student@example.test",
        role: "student"
    });

    await context.loadStudentPlacementData();
    const noPlacement = context.renderStudentCompany(student);
    assert.match(noPlacement, /No company assigned yet/);

    requestError = true;
    await context.loadStudentPlacementData();
    const failedRequest = context.renderStudentCompany(student);
    assert.match(failedRequest, /Could not load your placement/);
    assert.doesNotMatch(failedRequest, /No company assigned yet/);

    requestError = false;
    responsePayload = {
        _id: "b".repeat(24),
        company: {
            name: "Example Company",
            address: "100 Main Street",
            supervisor: "Supervisor",
            contact: "555-0100",
            isActive: false
        },
        supervisor: "Placement Supervisor",
        contact: "555-0101",
        startDate: "2026-12-01",
        endDate: null,
        status: "active"
    };
    await context.loadStudentPlacementData();
    const inactiveCompany = context.renderStudentCompany(student);
    assert.match(inactiveCompany, /Company inactive/);
    assert.match(inactiveCompany, /Example Company/);
    assert.match(inactiveCompany, /100 Main Street/);
    assert.match(inactiveCompany, /Dec 01, 2026/);
});

test("assignment confirms a placement created after the frontend's cached load", async () => {
    const source = fs.readFileSync(frontendPath, "utf8");
    const scriptStart = source.indexOf("<script>");
    const scriptEnd = source.indexOf("</script>", scriptStart);
    const calls = [];
    let confirmationMessage = "";
    let conflictOnRetry = false;
    const currentPlacementId = "c".repeat(24);
    const assignment = {
        studentId: "a".repeat(24),
        companyId: "b".repeat(24),
        startDate: "2026-12-03"
    };
    const context = {
        console,
        setTimeout,
        clearTimeout,
        document: {
            querySelector(selector) {
                return selector === "#app" ? { innerHTML: "" } : null;
            },
            querySelectorAll() {
                return [];
            },
            createElement() {
                return { className: "", textContent: "", remove() {} };
            },
            body: { appendChild() {} }
        },
        window: {
            confirm(message) {
                confirmationMessage = message;
                return true;
            },
            storage: {
                async get() {
                    return null;
                },
                async set() {}
            }
        },
        sessionStorage: {
            getItem() {
                return null;
            },
            setItem() {},
            removeItem() {}
        },
        fetch: async (url, options) => {
            calls.push({ url, options });
            if (calls.length === 1) {
                return {
                    ok: false,
                    status: 409,
                    async json() {
                        return {
                            code: "TRANSFER_CONFIRMATION_REQUIRED",
                            message: "An active placement exists.",
                            currentPlacement: {
                                _id: currentPlacementId,
                                startDate: "2026-11-01",
                                company: { name: "Current Placement Company" }
                            }
                        };
                    }
                };
            }
            if (conflictOnRetry) {
                return {
                    ok: false,
                    status: 409,
                    async json() {
                        return {
                            code: "PLACEMENT_CHANGED",
                            message: "The active placement changed."
                        };
                    }
                };
            }
            return {
                ok: true,
                status: 201,
                async json() {
                    return { _id: "d".repeat(24), status: "active" };
                }
            };
        }
    };

    vm.createContext(context);
    vm.runInContext(source.slice(scriptStart + "<script>".length, scriptEnd), context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(context.activePlacementForStudent(assignment.studentId), null);

    const result = await context.createPlacementWithTransferConfirmation(assignment);

    assert.equal(result.transferred, true);
    assert.equal(calls.length, 2);
    assert.match(confirmationMessage, /Current Placement Company/);
    assert.match(confirmationMessage, /Nov 01, 2026/);
    assert.deepEqual(JSON.parse(calls[0].options.body), assignment);
    assert.deepEqual(JSON.parse(calls[1].options.body), {
        ...assignment,
        confirmTransfer: true,
        expectedActivePlacementId: currentPlacementId
    });

    calls.length = 0;
    conflictOnRetry = true;
    await assert.rejects(
        context.createPlacementWithTransferConfirmation(assignment),
        error => error.code === "PLACEMENT_CHANGED"
    );
    assert.equal(calls.length, 2);
});

test("Add Company close and Cancel buttons remove the modal without submitting", async () => {
    const source = fs.readFileSync(frontendPath, "utf8");
    const scriptStart = source.indexOf("<script>");
    const scriptEnd = source.indexOf("</script>", scriptStart);
    const app = { innerHTML: "" };
    const overlays = [];
    let modalHtml = "";
    const companyForm = {
        submitHandler: null,
        addEventListener(type, handler) {
            if (type === "submit") this.submitHandler = handler;
        }
    };
    const makeCloseButton = () => ({
        clickHandler: null,
        addEventListener(type, handler) {
            if (type === "click") this.clickHandler = handler;
        }
    });
    const context = {
        console,
        setTimeout,
        clearTimeout,
        document: {
            querySelector(selector) {
                if (selector === "#app") return app;
                if (selector === "#modalOverlay") return overlays[0] || null;
                if (selector === "#companyForm") return companyForm;
                return null;
            },
            querySelectorAll(selector) {
                return selector === ".modal-overlay" ? [...overlays] : [];
            },
            createElement() {
                const closeButtons = [makeCloseButton(), makeCloseButton()];
                const overlay = {
                    addEventListener() {},
                    querySelectorAll(selector) {
                        return selector === "[data-close-modal]" ? closeButtons : [];
                    },
                    remove() {
                        const index = overlays.indexOf(this);
                        if (index !== -1) overlays.splice(index, 1);
                    }
                };
                return {
                    firstElementChild: overlay,
                    set innerHTML(value) {
                        modalHtml = value;
                    }
                };
            },
            body: {
                appendChild(element) {
                    overlays.push(element);
                }
            }
        },
        window: {
            storage: {
                async get() {
                    return null;
                },
                async set() {}
            }
        },
        sessionStorage: {
            getItem() {
                return null;
            },
            setItem() {},
            removeItem() {}
        },
        fetch: async () => {
            throw new Error("Unexpected API request in modal close test.");
        }
    };

    vm.createContext(context);
    vm.runInContext(source.slice(scriptStart + "<script>".length, scriptEnd), context);
    await new Promise(resolve => setImmediate(resolve));
    context.bindShellEvents = () => {};
    context.setAuthenticatedUser({
        id: "a".repeat(24),
        name: "Teacher One",
        email: "teacher@example.test",
        role: "teacher"
    });

    context.openModal(context.modalCompanyForm(null));
    assert.match(modalHtml, /<button type="button" data-close-modal>✕<\/button>/);
    assert.match(modalHtml, /<button class="btn secondary" type="button" data-close-modal>Cancel<\/button>/);
    const closeButton = overlays[0].querySelectorAll("[data-close-modal]")[0];
    closeButton.clickHandler({ preventDefault() {} });
    assert.equal(overlays.length, 0);
    assert.equal(companyForm.submitHandler !== null, true);

    context.openModal(context.modalCompanyForm(null));
    const cancelButton = overlays[0].querySelectorAll("[data-close-modal]")[1];
    cancelButton.clickHandler({ preventDefault() {} });
    assert.equal(overlays.length, 0);
});

test("teacher student roster shows loading and only shows empty after a successful empty response", async () => {
    let resolveStudents;
    const context = await createFrontendContext(() => new Promise(resolve => {
        resolveStudents = resolve;
    }));
    context.setAuthenticatedUser({
        id: "e".repeat(24),
        name: "Teacher",
        email: "teacher@example.test",
        role: "teacher"
    });

    const pendingLoad = context.loadTeacherStudentRoster();
    const loadingMarkup = context.renderAdminStudents();
    assert.match(loadingMarkup, /Loading students/);
    assert.match(loadingMarkup, /data-refresh-students/);
    assert.doesNotMatch(loadingMarkup, /No trainees yet/);

    resolveStudents(jsonResponse([]));
    assert.equal(await pendingLoad, true);
    assert.match(context.renderAdminStudents(), /No trainees yet/);
});

test("teacher student roster separates API failure from empty and can be retried", async () => {
    let requests = 0;
    const profile = studentProfile();
    const context = await createFrontendContext(async url => {
        if (url.endsWith("/students")) {
            requests += 1;
            if (requests === 1) throw new Error("Student service unavailable.");
            return jsonResponse([profile]);
        }
        if (url.endsWith("/attendance")) return jsonResponse([]);
        throw new Error(`Unexpected request: ${url}`);
    });
    const teacher = context.setAuthenticatedUser({
        id: "e".repeat(24),
        name: "Teacher",
        email: "teacher@example.test",
        role: "teacher"
    });

    assert.equal(await context.loadTeacherStudentRoster(), false);
    const errorMarkup = context.renderAdminStudents();
    assert.match(errorMarkup, /Student list unavailable/);
    assert.match(errorMarkup, /Student service unavailable/);
    assert.match(errorMarkup, /data-retry-students/);
    assert.doesNotMatch(errorMarkup, /No trainees yet/);

    await context.loadAttendanceData(teacher);
    assert.match(context.renderAdminStudents(), /Student list unavailable/);

    assert.equal(await context.loadTeacherStudentRoster(), true);
    assert.equal(context.allStudents().length, 1);
    assert.match(context.renderStudentsTable(context.allStudents()), /Student One/);
});

test("Manage fetches the latest profile and makes inactive students view-only", async () => {
    const listedProfile = studentProfile();
    const latestInactiveProfile = studentProfile({ isActive: false });
    const requests = [];
    let resolveFirstDetail;
    let detailRequests = 0;
    const context = await createFrontendContext((url, options) => {
        requests.push({ url, options });
        if (url.endsWith("/students")) return Promise.resolve(jsonResponse([listedProfile]));
        if (url.endsWith(`/students/${listedProfile._id}`)) {
            detailRequests += 1;
            if (detailRequests === 1) {
                return new Promise(resolve => {
                    resolveFirstDetail = resolve;
                });
            }
            return Promise.resolve(jsonResponse(latestInactiveProfile));
        }
        throw new Error(`Unexpected request: ${url}`);
    });
    context.setAuthenticatedUser({
        id: "e".repeat(24),
        name: "Teacher",
        email: "teacher@example.test",
        role: "teacher"
    });
    await context.loadTeacherStudentRoster();
    const student = context.allStudents()[0];
    context.render = () => {};

    const firstProfileLoad = context.openStudentManagement(student.id);
    assert.match(context.modalManageStudent(student.id)(), /Loading latest student profile/);
    resolveFirstDetail(jsonResponse({ message: "Student profile temporarily unavailable." }, 503));
    assert.equal(await firstProfileLoad, false);
    assert.match(context.modalManageStudent(student.id)(), /data-retry-student-profile/);

    assert.equal(await context.loadTeacherStudentProfile(student.id), true);
    const modalMarkup = context.modalManageStudent(student.id)();
    const rowMarkup = context.renderStudentsTable(context.allStudents());
    assert.match(requests[1].url, new RegExp(`/api/students/${listedProfile._id}$`));
    assert.equal(requests[1].options.headers.Authorization, "Bearer test-token");
    assert.match(modalMarkup, /student@example\.test/);
    assert.match(modalMarkup, /Inactive student/);
    assert.doesNotMatch(modalMarkup, /id="studentProfileForm"/);
    assert.doesNotMatch(modalMarkup, /id="assignCompanyForm"/);
    assert.doesNotMatch(modalMarkup, /id="activePlacementForm"/);
    assert.doesNotMatch(modalMarkup, /id="evalForm"/);
    assert.match(rowMarkup, /Inactive/);
    assert.match(rowMarkup, />View<\/button>/);
});

test("saved profile remains visible when the subsequent roster refresh fails", async () => {
    const profile = studentProfile();
    let rosterRequests = 0;
    const context = await createFrontendContext(async (url, options) => {
        if (url.endsWith("/students") && options.method === "GET") {
            rosterRequests += 1;
            if (rosterRequests > 1) throw new Error("Roster refresh unavailable.");
            return jsonResponse([profile]);
        }
        if (url.endsWith(`/students/${profile._id}`) && options.method === "GET") {
            return jsonResponse(profile);
        }
        if (url.endsWith(`/students/${profile._id}`) && options.method === "PUT") {
            return jsonResponse(studentProfile({ program: "Computer Science" }));
        }
        throw new Error(`Unexpected request: ${url}`);
    });
    context.setAuthenticatedUser({
        id: "e".repeat(24),
        name: "Teacher",
        email: "teacher@example.test",
        role: "teacher"
    });
    await context.loadTeacherStudentRoster();
    const student = context.allStudents()[0];
    await context.loadTeacherStudentProfile(student.id);
    assert.match(context.modalManageStudent(student.id)(), /id="studentProfileForm"/);

    const savedStudent = await context.saveTeacherStudentProfile(student.id, {
        studentId: student.studentId,
        program: "Computer Science",
        className: "",
        rollNo: "",
        phone: ""
    });
    assert.equal(savedStudent.program, "Computer Science");
    assert.equal(context.allStudents()[0].program, "Computer Science");

    assert.equal(await context.loadTeacherStudentRoster(), false);
    const markup = context.renderAdminStudents();
    assert.match(markup, /Roster refresh unavailable/);
    assert.match(markup, /Computer Science/);
    assert.doesNotMatch(markup, /No trainees yet/);
});
