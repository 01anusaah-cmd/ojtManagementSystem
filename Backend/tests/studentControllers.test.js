const assert = require("node:assert/strict");
const test = require("node:test");
const Student = require("../models/Student");
const protect = require("../middleware/authMiddleware");
const studentRouter = require("../routes/studentRoutes");

const studentId = "b".repeat(24);
const userId = "a".repeat(24);

const makeResponse = () => ({
    statusCode: 200,
    body: undefined,
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(body) {
        this.body = body;
        return this;
    }
});

const makeStudent = ({ isActive = true } = {}) => ({
    _id: studentId,
    user: userId,
    studentId: "student-01",
    program: "OJT",
    isActive,
    saved: false,
    async save() {
        this.saved = true;
    },
    async populate() {
        return this;
    },
    toObject() {
        return {
            _id: this._id,
            user: { _id: userId, name: "Student", email: "student@example.test" },
            studentId: this.studentId,
            program: this.program,
            isActive: this.isActive
        };
    }
});

const getUpdateGuard = () => {
    const route = studentRouter.stack
        .map((layer) => layer.route)
        .find((candidate) => candidate && candidate.path === "/:id" && candidate.methods.put);

    assert.ok(route, "PUT /:id should be registered");
    assert.equal(route.stack[0].handle, protect);
    return route.stack[1].handle;
};

test("teacher can update an active student profile", async (t) => {
    const student = makeStudent();
    t.mock.method(Student, "findById", async () => student);
    const response = makeResponse();
    const { updateStudent } = require("../controllers/studentControllers");

    await updateStudent(
        { params: { id: studentId }, body: { program: "Updated OJT" } },
        response
    );

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.program, "Updated OJT");
    assert.equal(student.saved, true);
});

test("teacher cannot update an inactive student profile", async (t) => {
    const student = makeStudent({ isActive: false });
    t.mock.method(Student, "findById", async () => student);
    const response = makeResponse();
    const { updateStudent } = require("../controllers/studentControllers");

    await updateStudent(
        { params: { id: studentId }, body: { program: "Updated OJT" } },
        response
    );

    assert.equal(response.statusCode, 409);
    assert.equal(response.body.message, "Inactive student profiles cannot be updated.");
    assert.equal(student.saved, false);
    assert.equal(student.program, "OJT");
});

test("student and unauthenticated users are blocked from the teacher update route", async () => {
    const guard = getUpdateGuard();

    const runGuard = async (user) => {
        const response = makeResponse();
        let nextCalled = false;
        await guard(
            user ? { user } : {},
            response,
            () => { nextCalled = true; }
        );
        return { response, nextCalled };
    };

    const studentRequest = await runGuard({ id: userId, role: "student" });
    assert.equal(studentRequest.response.statusCode, 403);
    assert.equal(studentRequest.nextCalled, false);

    const unauthenticatedRequest = await runGuard(undefined);
    assert.equal(unauthenticatedRequest.response.statusCode, 401);
    assert.equal(unauthenticatedRequest.nextCalled, false);
});

test("invalid student IDs are rejected before database lookup", async (t) => {
    const findById = t.mock.method(Student, "findById", async () => {
        throw new Error("Database lookup should not run for invalid IDs.");
    });
    const response = makeResponse();
    const { updateStudent } = require("../controllers/studentControllers");

    await updateStudent(
        { params: { id: "invalid-id" }, body: { program: "Updated OJT" } },
        response
    );

    assert.equal(response.statusCode, 400);
    assert.equal(response.body.message, "Invalid student ID.");
    assert.equal(findById.mock.calls.length, 0);
});
