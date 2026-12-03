const assert = require("node:assert/strict");
const test = require("node:test");
const { createPlan } = require("../scripts/migrateStudentIdentity");

const makeUser = (id, email, studentId) => ({
    _id: id,
    email,
    studentProfile: studentId
        ? {
            studentId,
            program: "Computer Science",
            className: "A",
            rollNo: 12,
            phone: "555-0100"
        }
        : undefined
});

const makeStudent = (id, fields = {}) => ({
    _id: id,
    ...fields
});

test("links by normalized email and only fills missing profile fields", () => {
    const user = makeUser("user-1", "STUDENT@example.test", "S-001");
    const existing = makeStudent("student-1", {
        email: " student@example.test ",
        phone: "555-0199"
    });

    const plan = createPlan([user], [existing]);

    assert.equal(plan.operations.length, 1);
    assert.equal(plan.operations[0].type, "update");
    assert.equal(plan.operations[0].matchMethod, "email");
    assert.deepEqual(plan.operations[0].fields, {
        user: "user-1",
        studentId: "s-001",
        program: "Computer Science",
        className: "A",
        rollNo: 12
    });
    assert.equal(plan.report.accountStatuses.linkedByEmail, 1);
});

test("falls back to a unique normalized Student ID when email differs", () => {
    const user = makeUser("user-1", "new@example.test", " S-002 ");
    const existing = makeStudent("student-1", {
        email: "old@example.test",
        studentId: "s-002"
    });

    const plan = createPlan([user], [existing]);

    assert.equal(plan.operations.length, 1);
    assert.equal(plan.operations[0].type, "update");
    assert.equal(plan.operations[0].matchMethod, "studentId");
    assert.equal(plan.report.accountStatuses.linkedByStudentId, 1);
    assert.equal(plan.report.possibleDuplicates.has(
        "Student ID matches with differing normalized emails"
    ), true);
});

test("does not link or create when an email matches multiple Student records", () => {
    const user = makeUser("user-1", "student@example.test", "s-003");
    const students = [
        makeStudent("student-1", { email: "student@example.test", studentId: "s-a" }),
        makeStudent("student-2", { email: "student@example.test", studentId: "s-b" })
    ];

    const plan = createPlan([user], students);

    assert.equal(plan.operations.length, 0);
    assert.equal(plan.report.accountStatuses.ambiguous, 1);
    assert.equal(plan.conflicts.size > 0, true);
});

test("does not choose between different email and Student ID matches", () => {
    const user = makeUser("user-1", "student@example.test", "s-004");
    const students = [
        makeStudent("student-1", { email: "student@example.test", studentId: "s-other" }),
        makeStudent("student-2", { email: "other@example.test", studentId: "s-004" })
    ];

    const plan = createPlan([user], students);

    assert.equal(plan.operations.length, 0);
    assert.equal(plan.report.accountStatuses.ambiguous, 1);
});

test("creates only when no existing record matches and identifiers rule out a duplicate", () => {
    const user = makeUser("user-1", "new@example.test", "s-005");
    const unrelated = makeStudent("student-1", {
        email: "other@example.test",
        studentId: "s-other"
    });

    const plan = createPlan([user], [unrelated]);

    assert.equal(plan.operations.length, 1);
    assert.equal(plan.operations[0].type, "create");
    assert.equal(plan.report.accountStatuses.createPlanned, 1);
});

test("blocks creation when a possible existing record is missing Student ID", () => {
    const user = makeUser("user-1", "new@example.test", "s-006");
    const incomplete = makeStudent("student-1", { email: "old@example.test" });

    const plan = createPlan([user], [incomplete]);

    assert.equal(plan.operations.length, 0);
    assert.equal(plan.report.accountStatuses.ambiguous, 0);
    assert.equal(plan.report.accountStatuses.blockedByUnresolvedRecord, 1);
    assert.equal(plan.report.unresolvedStudentRecords, 1);
    assert.equal(
        plan.conflicts.get("Unmatched Student records have incomplete identifiers."),
        1
    );
    assert.equal(
        plan.report.possibleDuplicates.has(
            "Unmatched Student records with incomplete identifiers"
        ),
        true
    );
    assert.doesNotMatch(JSON.stringify(plan.report), /new@example\.test|old@example\.test/);
});

test("reports unresolved records with email missing only", () => {
    const user = makeUser("user-1", "user@example.test");
    const student = makeStudent("student-1", {
        email: "   ",
        studentId: "s-existing"
    });

    const plan = createPlan([user], [student]);

    assert.deepEqual(plan.report.unresolvedIdentifierCounts, {
        missingEmailOnly: 1,
        missingStudentIdOnly: 0,
        missingBoth: 0
    });
});

test("reports unresolved records with Student ID missing only", () => {
    const user = makeUser("user-1", "user@example.test", "s-user");
    const student = makeStudent("student-1", {
        email: "old@example.test",
        studentId: "   "
    });

    const plan = createPlan([user], [student]);

    assert.deepEqual(plan.report.unresolvedIdentifierCounts, {
        missingEmailOnly: 0,
        missingStudentIdOnly: 1,
        missingBoth: 0
    });
});

test("reports unresolved records with both identifiers missing", () => {
    const user = makeUser("user-1", "user@example.test", "s-user");
    const student = makeStudent("student-1", {
        email: "   ",
        studentId: "   "
    });

    const plan = createPlan([user], [student]);

    assert.deepEqual(plan.report.unresolvedIdentifierCounts, {
        missingEmailOnly: 0,
        missingStudentIdOnly: 0,
        missingBoth: 1
    });
});

test("reports one unresolved Student record separately from three blocked accounts", () => {
    const users = [
        makeUser("user-1", "one@example.test", "s-101"),
        makeUser("user-2", "two@example.test", "s-102"),
        makeUser("user-3", "three@example.test", "s-103")
    ];
    const incomplete = makeStudent("student-1", { email: "old@example.test" });

    const plan = createPlan(users, [incomplete]);

    assert.equal(plan.operations.length, 0);
    assert.equal(plan.report.accountStatuses.ambiguous, 0);
    assert.equal(plan.report.accountStatuses.blockedByUnresolvedRecord, 3);
    assert.equal(plan.report.unresolvedStudentRecords, 1);
    assert.equal(plan.report.possibleDuplicates.get(
        "Unmatched Student records with incomplete identifiers"
    ), 1);
    assert.equal(plan.conflicts.get(
        "Unmatched Student records have incomplete identifiers."
    ), 1);
});

test("does not treat an incomplete record with a different known Student ID as a candidate", () => {
    const user = makeUser("user-1", "new@example.test", "s-007");
    const unrelated = makeStudent("student-1", {
        studentId: "s-other"
    });

    const plan = createPlan([user], [unrelated]);

    assert.equal(plan.operations.length, 1);
    assert.equal(plan.operations[0].type, "create");
    assert.equal(plan.report.accountStatuses.blockedByUnresolvedRecord, 0);
    assert.equal(plan.report.unresolvedStudentRecords, 0);
    assert.equal(plan.conflicts.size, 0);
});

test("reports unmatched accounts and existing records without exposing their identifiers", () => {
    const user = makeUser("user-1", "new@example.test");
    const student = makeStudent("student-1", {
        email: "other@example.test",
        studentId: "s-other"
    });

    const plan = createPlan([user], [student]);
    const reportText = JSON.stringify(plan.report);

    assert.equal(plan.report.accountStatuses.unmatched, 1);
    assert.equal(plan.report.unmatchedStudentRecords, 1);
    assert.doesNotMatch(reportText, /new@example\.test|other@example\.test|s-other/);
});

test("blocks normalized duplicate User emails before planning tentative matches", () => {
    const users = [
        makeUser("user-1", "shared@example.test", "s-201"),
        makeUser("user-2", " SHARED@example.test ", "s-202")
    ];
    const student = makeStudent("student-1", {
        email: "shared@example.test"
    });

    const plan = createPlan(users, [student]);

    assert.equal(plan.operations.length, 0);
    assert.equal(plan.report.accountStatuses.unambiguouslyMatched, 0);
    assert.equal(plan.report.accountStatuses.linkedByEmail, 0);
    assert.equal(plan.report.accountStatuses.createPlanned, 0);
    assert.equal(plan.report.accountStatuses.blockedByDuplicateUserIdentifiers, 2);
    assert.equal(plan.report.accountStatuses.blockedByDuplicateUserEmail, 2);
    assert.equal(plan.report.accountStatuses.blockedByDuplicateUserStudentId, 0);
});

test("blocks normalized duplicate User Student IDs before planning tentative matches", () => {
    const users = [
        makeUser("user-1", "one@example.test", " S-203 "),
        makeUser("user-2", "two@example.test", "s-203")
    ];
    const student = makeStudent("student-1", {
        email: "other@example.test",
        studentId: "s-203"
    });

    const plan = createPlan(users, [student]);

    assert.equal(plan.operations.length, 0);
    assert.equal(plan.report.accountStatuses.unambiguouslyMatched, 0);
    assert.equal(plan.report.accountStatuses.linkedByStudentId, 0);
    assert.equal(plan.report.accountStatuses.createPlanned, 0);
    assert.equal(plan.report.accountStatuses.blockedByDuplicateUserIdentifiers, 2);
    assert.equal(plan.report.accountStatuses.blockedByDuplicateUserEmail, 0);
    assert.equal(plan.report.accountStatuses.blockedByDuplicateUserStudentId, 2);
});
