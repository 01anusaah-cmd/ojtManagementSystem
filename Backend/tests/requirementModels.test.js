const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");
const Requirement = require("../models/Requirement");
const RequirementSubmission = require("../models/RequirementSubmission");

const requirementId = "c".repeat(24);
const studentId = "b".repeat(24);
const userId = "a".repeat(24);
const checksum = "d".repeat(64);

const makeSubmission = (overrides = {}) => new RequirementSubmission({
    requirement: requirementId,
    student: studentId,
    attemptNumber: 1,
    storageKey: "private/requirements/opaque-key",
    originalName: "document.pdf",
    mimeType: "application/pdf",
    size: 1024,
    checksum,
    ...overrides
});

const validationError = async (document) =>
    document.validate().then(() => null, (error) => error);

test("requirement requires its title and creator and defaults to active and required", async () => {
    const invalid = await validationError(new Requirement());
    assert.ok(invalid.errors.title);
    assert.ok(invalid.errors.createdBy);

    const requirement = new Requirement({ title: "  Internship agreement  ", createdBy: userId });
    await requirement.validate();

    assert.equal(requirement.title, "Internship agreement");
    assert.equal(requirement.isRequired, true);
    assert.equal(requirement.isActive, true);
    assert.equal(Requirement.schema.options.timestamps, true);
    assert.equal(Requirement.schema.path("createdBy").options.ref, "User");
    assert.equal(Requirement.schema.path("updatedBy").options.ref, "User");
});

test("submission requires valid Requirement and Student references", async () => {
    const submission = makeSubmission();
    await submission.validate();

    assert.ok(submission.requirement instanceof mongoose.Types.ObjectId);
    assert.ok(submission.student instanceof mongoose.Types.ObjectId);
    assert.equal(RequirementSubmission.schema.path("requirement").options.ref, "Requirement");
    assert.equal(RequirementSubmission.schema.path("student").options.ref, "Student");
    assert.equal(RequirementSubmission.schema.path("reviewedBy").options.ref, "User");

    const invalid = await validationError(makeSubmission({ student: "not-an-object-id" }));
    assert.ok(invalid.errors.student);
});

test("submission accepts only pending, approved, and rejected statuses", async () => {
    for (const status of ["pending", "approved", "rejected"]) {
        await makeSubmission({ status }).validate();
    }

    const invalid = await validationError(makeSubmission({ status: "not-submitted" }));
    assert.ok(invalid.errors.status);
    assert.equal(makeSubmission().status, "pending");
});

test("attempt number must be a positive safe integer", async () => {
    await makeSubmission({ attemptNumber: 1 }).validate();

    for (const attemptNumber of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        const invalid = await validationError(makeSubmission({ attemptNumber }));
        assert.ok(invalid.errors.attemptNumber, `Expected ${attemptNumber} to be rejected`);
    }
});

test("file metadata is required and validated", async () => {
    await makeSubmission().validate();

    const invalidCases = [
        { storageKey: "" },
        { originalName: "" },
        { mimeType: "not-a-mime-type" },
        { size: 0 },
        { size: 1.5 },
        { checksum: "not-a-sha256-digest" }
    ];

    for (const overrides of invalidCases) {
        const invalid = await validationError(makeSubmission(overrides));
        const field = Object.keys(overrides)[0];
        assert.ok(invalid.errors[field], `Expected ${field} to be rejected`);
    }
});

test("indexes support history lookup, ordered attempts, status filtering, and unique attempts", () => {
    const indexes = RequirementSubmission.schema.indexes();

    assert.ok(indexes.some(([keys, options]) =>
        keys.student === 1 &&
        keys.requirement === 1 &&
        keys.attemptNumber === 1 &&
        options.unique === true
    ));
    assert.ok(indexes.some(([keys]) =>
        keys.status === 1 && keys.submittedAt === -1
    ));
});

test("separate rejected and pending attempts preserve submission history", async () => {
    const rejectedAttempt = makeSubmission({ attemptNumber: 1, status: "rejected" });
    const replacementAttempt = makeSubmission({ attemptNumber: 2, status: "pending" });

    await rejectedAttempt.validate();
    await replacementAttempt.validate();

    assert.equal(rejectedAttempt.requirement.toString(), replacementAttempt.requirement.toString());
    assert.equal(rejectedAttempt.student.toString(), replacementAttempt.student.toString());
    assert.equal(rejectedAttempt.attemptNumber, 1);
    assert.equal(rejectedAttempt.status, "rejected");
    assert.equal(replacementAttempt.attemptNumber, 2);
    assert.equal(replacementAttempt.status, "pending");
    for (const field of [
        "requirement",
        "student",
        "attemptNumber",
        "storageKey",
        "originalName",
        "mimeType",
        "size",
        "checksum",
        "submittedAt"
    ]) {
        assert.equal(RequirementSubmission.schema.path(field).options.immutable, true);
    }
});
