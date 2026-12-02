const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const frontendPath = path.resolve(__dirname, "..", "..", "Frontend", "index.html");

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
    await context.loadAttendanceData(teacher);

    assert.equal(context.allStudents().length, 1);
    assert.equal(context.totalApprovedHours(studentUserId), 9);
    assert.equal(context.pendingDtrCount(), 1);
    assert.deepEqual(requests.map((url) => new URL(url, "http://127.0.0.1:5500").pathname), [
        "/api/students",
        "/api/attendance"
    ]);
});
