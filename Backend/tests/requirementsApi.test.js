const assert = require("node:assert/strict");
const test = require("node:test");
const protect = require("../middleware/authMiddleware");
const requirementRouter = require("../routes/requirementRoutes");
const submissionRouter = require("../routes/submissionRoutes");
const {
    createRequirementControllers,
    validateRequirementInput
} = require("../controllers/requirementControllers");
const {
    createSubmissionControllers,
    validateReviewInput
} = require("../controllers/submissionControllers");

const userId = "a".repeat(24);
const otherUserId = "b".repeat(24);
const studentId = "c".repeat(24);
const requirementId = "d".repeat(24);
const submissionId = "e".repeat(24);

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

const queryFor = (value) => ({
    sort() {
        return this;
    },
    populate() {
        return this;
    },
    select() {
        return Promise.resolve(value);
    },
    lean() {
        return Promise.resolve(value);
    }
});

const routeFor = (router, path, method) => {
    const route = router.stack
        .map((layer) => layer.route)
        .find((candidate) => candidate && candidate.path === path && candidate.methods[method]);
    assert.ok(route, `${method.toUpperCase()} ${path} should be registered`);
    return route;
};

test("requirement validation rejects protected fields and malformed values", () => {
    assert.deepEqual(
        validateRequirementInput({
            title: "Workplace Agreement",
            deadline: "2026-12-31",
            isRequired: false
        }).value.title,
        "Workplace Agreement"
    );
    assert.match(
        validateRequirementInput({ title: "Agreement", createdBy: otherUserId }).error,
        /title and optional description/
    );
    assert.match(
        validateRequirementInput({ title: " " }).error,
        /non-empty/
    );
    assert.match(
        validateRequirementInput({ title: "Agreement", deadline: "2026-02-30" }).error,
        /YYYY-MM-DD/
    );
    assert.match(
        validateRequirementInput({ title: "Agreement", isRequired: "true" }).error,
        /boolean/
    );
    assert.ok(validateRequirementInput({ title: "Agreement", isActive: false }).error);
    assert.equal(
        validateRequirementInput({ isActive: false }, { partial: true }).value.isActive,
        false
    );
    assert.match(
        validateRequirementInput({ isActive: "false" }, { partial: true }).error,
        /boolean/
    );
});

test("students see active requirements while teachers see all requirements", async () => {
    const activeRequirements = [{ _id: requirementId, isActive: true }];
    let studentFilter;
    const studentControllers = createRequirementControllers({
        RequirementModel: {
            find(filter) {
                studentFilter = filter;
                return queryFor(activeRequirements);
            }
        }
    });
    const studentResponse = makeResponse();

    await studentControllers.getRequirements({ user: { role: "student" } }, studentResponse);

    assert.deepEqual(studentFilter, { isActive: true });
    assert.deepEqual(studentResponse.body, activeRequirements);

    let teacherFilter;
    const teacherControllers = createRequirementControllers({
        RequirementModel: {
            find(filter) {
                teacherFilter = filter;
                return queryFor(activeRequirements);
            }
        }
    });
    await teacherControllers.getRequirements({ user: { role: "teacher" } }, makeResponse());
    assert.deepEqual(teacherFilter, {});
});

test("teacher creates a requirement using the authenticated creator ID", async () => {
    let created;
    const controllers = createRequirementControllers({
        RequirementModel: {
            async create(value) {
                created = value;
                return { _id: requirementId, ...value };
            }
        }
    });
    const response = makeResponse();

    await controllers.createRequirement(
        {
            user: { id: userId },
            body: {
                title: "Workplace Agreement",
                description: "Signed agreement",
                createdBy: otherUserId
            }
        },
        response
    );

    assert.equal(response.statusCode, 400);
    assert.equal(created, undefined);

    await controllers.createRequirement(
        { user: { id: userId }, body: { title: "Workplace Agreement" } },
        response
    );
    assert.equal(response.statusCode, 201);
    assert.equal(created.createdBy, userId);
    assert.equal(created.title, "Workplace Agreement");
});

test("teacher updates and deactivates requirements with authenticated updatedBy", async () => {
    let updateCall;
    const controllers = createRequirementControllers({
        RequirementModel: {
            findByIdAndUpdate(id, update, options) {
                updateCall = { id, update, options };
                return { lean: async () => ({ _id: requirementId, ...update.$set }) };
            }
        }
    });
    const response = makeResponse();

    await controllers.updateRequirement(
        {
            params: { id: requirementId },
            user: { id: userId },
            body: { title: "Updated agreement", isActive: false }
        },
        response
    );

    assert.equal(response.statusCode, 200);
    assert.equal(updateCall.id, requirementId);
    assert.equal(updateCall.update.$set.title, "Updated agreement");
    assert.equal(updateCall.update.$set.isActive, false);
    assert.equal(updateCall.update.$set.updatedBy, userId);
    assert.deepEqual(updateCall.options, { new: true, runValidators: true });
});

test("requirement updates reject invalid IDs, fields, and missing requirements", async () => {
    let lookupCount = 0;
    const controllers = createRequirementControllers({
        RequirementModel: {
            findByIdAndUpdate() {
                lookupCount++;
                return { lean: async () => null };
            }
        }
    });
    const invalidIdResponse = makeResponse();

    await controllers.updateRequirement(
        { params: { id: "bad-id" }, user: { id: userId }, body: { title: "Updated" } },
        invalidIdResponse
    );
    assert.equal(invalidIdResponse.statusCode, 400);
    assert.equal(lookupCount, 0);

    const invalidFieldResponse = makeResponse();
    await controllers.updateRequirement(
        {
            params: { id: requirementId },
            user: { id: userId },
            body: { createdBy: otherUserId }
        },
        invalidFieldResponse
    );
    assert.equal(invalidFieldResponse.statusCode, 400);
    assert.equal(lookupCount, 0);

    const missingResponse = makeResponse();
    await controllers.updateRequirement(
        { params: { id: requirementId }, user: { id: userId }, body: { isActive: false } },
        missingResponse
    );
    assert.equal(missingResponse.statusCode, 404);
    assert.equal(missingResponse.body.message, "Requirement not found.");
});

test("student submissions are selected only through their linked active Student profile", async () => {
    let studentFilter;
    let submissionFilter;
    const expected = [{
        _id: submissionId,
        student: studentId,
        storageKey: "private/secret-key",
        requirement: { _id: requirementId, title: "Agreement" }
    }];
    const controllers = createSubmissionControllers({
        StudentModel: {
            findOne(filter) {
                studentFilter = filter;
                return { select: async () => ({ _id: studentId }) };
            }
        },
        SubmissionModel: {
            find(filter) {
                submissionFilter = filter;
                return queryFor(expected);
            }
        }
    });
    const response = makeResponse();

    await controllers.getMySubmissions(
        { user: { id: userId }, body: { studentId: otherUserId } },
        response
    );

    assert.deepEqual(studentFilter, { user: userId, isActive: { $ne: false } });
    assert.deepEqual(submissionFilter, { student: studentId });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body[0].requirement.title, "Agreement");
    assert.equal("storageKey" in response.body[0], false);
});

test("student submissions return 404 when no linked active profile exists", async () => {
    let submissionQueryCalled = false;
    const controllers = createSubmissionControllers({
        StudentModel: {
            findOne() {
                return { select: async () => null };
            }
        },
        SubmissionModel: {
            find() {
                submissionQueryCalled = true;
                return queryFor([]);
            }
        }
    });
    const response = makeResponse();

    await controllers.getMySubmissions({ user: { id: userId } }, response);

    assert.equal(response.statusCode, 404);
    assert.equal(submissionQueryCalled, false);
});

test("teacher submission listing supports status filtering and hides storage keys", async () => {
    let filter;
    const controllers = createSubmissionControllers({
        SubmissionModel: {
            find(value) {
                filter = value;
                return queryFor([{
                    _id: submissionId,
                    status: "pending",
                    storageKey: "private/secret-key",
                    student: { studentId: "ojt-1", user: { name: "Student" } },
                    requirement: { title: "Agreement" }
                }]);
            }
        }
    });
    const response = makeResponse();

    await controllers.getSubmissions({ query: { status: "pending" } }, response);

    assert.deepEqual(filter, { status: "pending" });
    assert.equal(response.body[0].student.user.name, "Student");
    assert.equal(response.body[0].requirement.title, "Agreement");
    assert.equal("storageKey" in response.body[0], false);
});

test("invalid submission status filters are rejected", async () => {
    const controllers = createSubmissionControllers({
        SubmissionModel: {
            find() {
                throw new Error("Invalid filters must be rejected before querying.");
            }
        }
    });
    const response = makeResponse();

    await controllers.getSubmissions({ query: { status: "all" } }, response);

    assert.equal(response.statusCode, 400);
    assert.match(response.body.message, /pending, approved, or rejected/);
});

test("review validation only accepts approved or rejected status and requires rejection feedback", () => {
    assert.deepEqual(validateReviewInput({ status: "approved" }).value, {
        status: "approved",
        feedback: ""
    });
    assert.deepEqual(validateReviewInput({
        status: "rejected",
        feedback: "Please upload a signed copy."
    }).value, {
        status: "rejected",
        feedback: "Please upload a signed copy."
    });
    assert.match(validateReviewInput({ status: "rejected" }).error, /Feedback is required/);
    assert.match(validateReviewInput({ status: "pending" }).error, /approved or rejected/);
    assert.match(validateReviewInput({ status: "approved", reviewedBy: otherUserId }).error, /only status/);
});

test("teacher approves a pending submission and server sets review identity and time", async () => {
    let updateCall;
    const controllers = createSubmissionControllers({
        SubmissionModel: {
            async findOneAndUpdate(filter, update, options) {
                updateCall = { filter, update, options };
                return {
                    _id: submissionId,
                    status: update.$set.status,
                    feedback: update.$set.feedback,
                    reviewedBy: update.$set.reviewedBy,
                    reviewedAt: update.$set.reviewedAt,
                    storageKey: "private/secret-key"
                };
            }
        }
    });
    const response = makeResponse();

    await controllers.reviewSubmission(
        {
            params: { id: submissionId },
            user: { id: userId },
            body: { status: "approved", feedback: "Verified" }
        },
        response
    );

    assert.deepEqual(updateCall.filter, { _id: submissionId, status: "pending" });
    assert.equal(updateCall.update.$set.status, "approved");
    assert.equal(updateCall.update.$set.feedback, "Verified");
    assert.equal(updateCall.update.$set.reviewedBy, userId);
    assert.ok(updateCall.update.$set.reviewedAt instanceof Date);
    assert.deepEqual(updateCall.options, { new: true, runValidators: true });
    assert.equal(response.statusCode, 200);
    assert.equal("storageKey" in response.body, false);
});

test("teacher rejects a pending submission only with feedback", async () => {
    let update;
    const controllers = createSubmissionControllers({
        SubmissionModel: {
            async findOneAndUpdate(_filter, updateValue) {
                update = updateValue;
                return { _id: submissionId, ...updateValue.$set };
            }
        }
    });
    const missingFeedbackResponse = makeResponse();

    await controllers.reviewSubmission(
        {
            params: { id: submissionId },
            user: { id: userId },
            body: { status: "rejected" }
        },
        missingFeedbackResponse
    );
    assert.equal(missingFeedbackResponse.statusCode, 400);
    assert.equal(update, undefined);

    const response = makeResponse();
    await controllers.reviewSubmission(
        {
            params: { id: submissionId },
            user: { id: userId },
            body: { status: "rejected", feedback: "Please correct the document." }
        },
        response
    );
    assert.equal(response.statusCode, 200);
    assert.equal(update.$set.status, "rejected");
    assert.equal(update.$set.feedback, "Please correct the document.");
});

test("review rejects invalid IDs, missing submissions, and already reviewed submissions", async () => {
    let findCalls = 0;
    let existsResult = false;
    const controllers = createSubmissionControllers({
        SubmissionModel: {
            async findOneAndUpdate() {
                findCalls++;
                return null;
            },
            async exists() {
                return existsResult;
            }
        }
    });

    const invalidResponse = makeResponse();
    await controllers.reviewSubmission(
        { params: { id: "bad-id" }, body: { status: "approved" }, user: { id: userId } },
        invalidResponse
    );
    assert.equal(invalidResponse.statusCode, 400);
    assert.equal(findCalls, 0);

    existsResult = true;
    const reviewedResponse = makeResponse();
    await controllers.reviewSubmission(
        {
            params: { id: submissionId },
            body: { status: "approved" },
            user: { id: userId }
        },
        reviewedResponse
    );
    assert.equal(reviewedResponse.statusCode, 409);

    existsResult = false;
    const missingResponse = makeResponse();
    await controllers.reviewSubmission(
        {
            params: { id: submissionId },
            body: { status: "approved" },
            user: { id: userId }
        },
        missingResponse
    );
    assert.equal(missingResponse.statusCode, 404);
});

test("routes enforce roles and expose no submission creation or delete endpoint", async () => {
    const requirementGet = routeFor(requirementRouter, "/", "get");
    const requirementPost = routeFor(requirementRouter, "/", "post");
    const requirementPatch = routeFor(requirementRouter, "/:id", "patch");
    const submissionMe = routeFor(submissionRouter, "/me", "get");
    const submissionGet = routeFor(submissionRouter, "/", "get");
    const submissionReview = routeFor(submissionRouter, "/:id/review", "patch");
    const submissionFile = routeFor(submissionRouter, "/:id/file", "get");
    const uploadRoute = routeFor(requirementRouter, "/:id/submissions", "post");

    for (const route of [
        requirementGet,
        requirementPost,
        requirementPatch,
        uploadRoute,
        submissionMe,
        submissionGet,
        submissionReview,
        submissionFile
    ]) {
        assert.equal(route.stack[0].handle, protect);
    }

    const runGuard = async (guard, user) => {
        const response = makeResponse();
        let nextCalled = false;
        await guard(user ? { user } : {}, response, () => { nextCalled = true; });
        return { response, nextCalled };
    };

    assert.equal((await runGuard(requirementGet.stack[1].handle, { role: "student" })).nextCalled, true);
    assert.equal((await runGuard(requirementGet.stack[1].handle, { role: "teacher" })).nextCalled, true);
    assert.equal((await runGuard(requirementPost.stack[1].handle, { role: "student" })).response.statusCode, 403);
    assert.equal((await runGuard(requirementPatch.stack[1].handle, { role: "student" })).response.statusCode, 403);
    assert.equal((await runGuard(submissionMe.stack[1].handle, { role: "teacher" })).response.statusCode, 403);
    assert.equal((await runGuard(submissionGet.stack[1].handle, { role: "student" })).response.statusCode, 403);
    assert.equal((await runGuard(submissionReview.stack[1].handle, { role: "student" })).response.statusCode, 403);
    assert.equal((await runGuard(submissionReview.stack[1].handle, undefined)).response.statusCode, 401);
    assert.equal((await runGuard(uploadRoute.stack[1].handle, { role: "student" })).nextCalled, true);
    assert.equal((await runGuard(uploadRoute.stack[1].handle, { role: "teacher" })).response.statusCode, 403);
    assert.equal((await runGuard(submissionFile.stack[1].handle, { role: "student" })).nextCalled, true);
    assert.equal((await runGuard(submissionFile.stack[1].handle, { role: "teacher" })).nextCalled, true);
    const invalidRequirementIdResponse = makeResponse();
    let uploadMiddlewareReached = false;
    await uploadRoute.stack[2].handle(
        { params: { id: "invalid-id" } },
        invalidRequirementIdResponse,
        () => { uploadMiddlewareReached = true; }
    );
    assert.equal(invalidRequirementIdResponse.statusCode, 400);
    assert.equal(uploadMiddlewareReached, false);
    assert.equal(submissionRouter.stack.map((layer) => layer.route).filter(
        (route) => route && route.methods.post
    ).length, 0);
    assert.equal(requirementRouter.stack.map((layer) => layer.route).filter(
        (route) => route && route.methods.delete
    ).length, 0);
    assert.equal(submissionRouter.stack.map((layer) => layer.route).filter(
        (route) => route && route.methods.delete
    ).length, 0);
});
