const mongoose = require("mongoose");

mongoose.set("autoIndex", false);

const User = require("../models/User");
const Student = require("../models/Student");

const normalizeEmail = (value) => (
    typeof value === "string" ? value.trim().toLowerCase() : ""
);
const normalizeStudentId = (value) => (
    typeof value === "string" ? value.trim().toLowerCase() : ""
);
const hasValue = (value) => value !== undefined && value !== null && value !== "";
const idOf = (value) => value && value.toString();

const groupBy = (records, keySelector) => {
    const groups = new Map();

    for (const record of records) {
        const key = keySelector(record);
        if (!key) {
            continue;
        }

        const group = groups.get(key) || [];
        group.push(record);
        groups.set(key, group);
    }

    return groups;
};

const createPlan = (users, students) => {
    const operations = [];
    const conflicts = new Map();
    const possibleDuplicates = new Map();
    const matchedStudentIds = new Set();
    const unresolvedStudentIds = new Set();
    const accountStatuses = {
        unambiguouslyMatched: 0,
        linkedByEmail: 0,
        linkedByStudentId: 0,
        alreadyLinked: 0,
        createPlanned: 0,
        ambiguous: 0,
        blockedByDuplicateUserIdentifiers: 0,
        blockedByDuplicateUserEmail: 0,
        blockedByDuplicateUserStudentId: 0,
        blockedByUnresolvedRecord: 0,
        unmatched: 0
    };
    const studentsByUser = groupBy(students, (student) => idOf(student.user));
    const studentsByEmail = groupBy(students, (student) => normalizeEmail(student.email));
    const studentsByStudentId = groupBy(
        students,
        (student) => normalizeStudentId(student.studentId)
    );
    const usersByEmail = groupBy(users, (user) => normalizeEmail(user.email));
    const usersByStudentId = groupBy(
        users,
        (user) => normalizeStudentId(user.studentProfile?.studentId)
    );

    const addCount = (map, label, amount = 1) => {
        map.set(label, (map.get(label) || 0) + amount);
    };
    const addConflict = (label) => addCount(conflicts, label);
    const addPossibleDuplicate = (label) => addCount(possibleDuplicates, label);

    for (const group of usersByEmail.values()) {
        if (group.length > 1) {
            addConflict("Multiple student accounts share a normalized email.");
            addPossibleDuplicate("Duplicate normalized User emails");
        }
    }

    for (const group of usersByStudentId.values()) {
        if (group.length > 1) {
            addConflict("Multiple student accounts share a normalized Student ID.");
            addPossibleDuplicate("Duplicate normalized User Student IDs");
        }
    }

    for (const group of studentsByEmail.values()) {
        if (group.length > 1) {
            addPossibleDuplicate("Student records share a normalized email");
        }
    }

    for (const group of studentsByStudentId.values()) {
        if (group.length > 1) {
            addConflict("Existing Student records share a normalized Student ID.");
            addPossibleDuplicate("Duplicate normalized Student IDs");
        }
    }

    for (const group of studentsByUser.values()) {
        if (group.length > 1) {
            addConflict("Multiple Student records are linked to one User.");
            addPossibleDuplicate("Multiple Student records linked to one User");
        }
    }

    const planUpdate = (user, student, matchMethod) => {
        const userId = idOf(user._id);
        const legacyProfile = user.studentProfile || {};
        const userStudentId = normalizeStudentId(legacyProfile.studentId);
        const existingStudentId = normalizeStudentId(student.studentId);

        if (userStudentId && existingStudentId && userStudentId !== existingStudentId) {
            addConflict("Email and Student ID evidence conflict for an account.");
            addPossibleDuplicate("Conflicting email and Student ID matches");
            accountStatuses.ambiguous += 1;
            return false;
        }

        const fields = {};
        if (!student.user) {
            fields.user = user._id;
        }

        for (const field of ["studentId", "program", "className", "rollNo", "phone"]) {
            if (!hasValue(student[field]) && hasValue(legacyProfile[field])) {
                fields[field] = field === "studentId"
                    ? normalizeStudentId(legacyProfile[field])
                    : legacyProfile[field];
            }
        }

        if (Object.keys(fields).length) {
            operations.push({
                type: "update",
                recordId: student._id,
                expectedUser: student.user ? userId : null,
                matchMethod,
                fields
            });
        }

        matchedStudentIds.add(idOf(student._id));
        accountStatuses.unambiguouslyMatched += 1;
        if (matchMethod === "email") {
            accountStatuses.linkedByEmail += 1;
        } else if (matchMethod === "studentId") {
            accountStatuses.linkedByStudentId += 1;
            if (
                normalizeEmail(user.email) &&
                normalizeEmail(student.email) &&
                normalizeEmail(user.email) !== normalizeEmail(student.email)
            ) {
                addPossibleDuplicate("Student ID matches with differing normalized emails");
            }
        } else {
            accountStatuses.alreadyLinked += 1;
        }

        return true;
    };

    for (const user of users) {
        const userId = idOf(user._id);
        const email = normalizeEmail(user.email);
        const studentId = normalizeStudentId(user.studentProfile?.studentId);
        const duplicateUserEmail = Boolean(
            email && (usersByEmail.get(email) || []).length > 1
        );
        const duplicateUserStudentId = Boolean(
            studentId && (usersByStudentId.get(studentId) || []).length > 1
        );

        if (duplicateUserEmail || duplicateUserStudentId) {
            accountStatuses.blockedByDuplicateUserIdentifiers += 1;
            if (duplicateUserEmail) {
                accountStatuses.blockedByDuplicateUserEmail += 1;
            }
            if (duplicateUserStudentId) {
                accountStatuses.blockedByDuplicateUserStudentId += 1;
            }
            continue;
        }

        const emailMatches = email ? studentsByEmail.get(email) || [] : [];
        const studentIdMatches = studentId
            ? studentsByStudentId.get(studentId) || []
            : [];
        const linkedRecords = studentsByUser.get(userId) || [];

        if (linkedRecords.length > 1) {
            accountStatuses.ambiguous += 1;
            continue;
        }

        const linkedRecord = linkedRecords[0];
        if (linkedRecord) {
            const conflictingMatches = [...emailMatches, ...studentIdMatches].filter(
                (record) => idOf(record._id) !== idOf(linkedRecord._id)
            );
            if (conflictingMatches.length) {
                addConflict("An already-linked account also matches another Student record.");
                addPossibleDuplicate("Existing links overlap another email or Student ID match");
                accountStatuses.ambiguous += 1;
                continue;
            }

            planUpdate(user, linkedRecord, "alreadyLinked");
            continue;
        }

        if (emailMatches.length > 1 || studentIdMatches.length > 1) {
            addConflict("Email or Student ID matches multiple Student records.");
            addPossibleDuplicate("An account matches multiple Student records");
            accountStatuses.ambiguous += 1;
            continue;
        }

        const emailMatch = emailMatches[0];
        const studentIdMatch = studentIdMatches[0];

        if (emailMatch && studentIdMatch && idOf(emailMatch._id) !== idOf(studentIdMatch._id)) {
            addConflict("Email and Student ID identify different Student records.");
            addPossibleDuplicate("Email and Student ID matches point to different records");
            accountStatuses.ambiguous += 1;
            continue;
        }

        const candidate = emailMatch || studentIdMatch;
        if (candidate) {
            if (candidate.user && idOf(candidate.user) !== userId) {
                addConflict("A matching Student record is already linked to another User.");
                addPossibleDuplicate("A matching Student record is linked to another User");
                accountStatuses.ambiguous += 1;
                continue;
            }

            const method = emailMatch ? "email" : "studentId";
            if (planUpdate(user, candidate, method)) {
                continue;
            }
            continue;
        }

        const unresolvedRecords = students.filter((student) => {
            if (idOf(student.user) === userId) {
                return false;
            }

            const existingStudentId = normalizeStudentId(student.studentId);
            const hasIncompleteIdentity = (
                !normalizeEmail(student.email) || !existingStudentId
            );
            const studentIdRulesOutMatch = (
                studentId &&
                existingStudentId &&
                studentId !== existingStudentId
            );

            return hasIncompleteIdentity && !studentIdRulesOutMatch;
        });

        if (unresolvedRecords.length) {
            for (const student of unresolvedRecords) {
                unresolvedStudentIds.add(idOf(student._id));
            }
            accountStatuses.blockedByUnresolvedRecord += 1;
            continue;
        }

        if (studentId) {
            const fields = {
                user: user._id,
                studentId
            };
            for (const field of ["program", "className", "rollNo", "phone"]) {
                if (hasValue(user.studentProfile?.[field])) {
                    fields[field] = user.studentProfile[field];
                }
            }

            operations.push({
                type: "create",
                userId: user._id,
                matchMethod: "new",
                fields
            });
            accountStatuses.createPlanned += 1;
        } else {
            accountStatuses.unmatched += 1;
        }
    }

    const projectedStudentIds = new Map();
    for (const student of students) {
        const update = operations.find(
            (operation) =>
                operation.type === "update" &&
                idOf(operation.recordId) === idOf(student._id)
        );
        const projectedStudentId = normalizeStudentId(
            update && update.fields.studentId !== undefined
                ? update.fields.studentId
                : student.studentId
        );

        if (projectedStudentId) {
            addCount(projectedStudentIds, projectedStudentId);
        }
    }

    for (const operation of operations) {
        if (operation.type === "create") {
            addCount(projectedStudentIds, normalizeStudentId(operation.fields.studentId));
        }
    }

    for (const [studentId, count] of projectedStudentIds) {
        if (studentId && count > 1) {
            addConflict("The planned changes would create duplicate Student IDs.");
            addPossibleDuplicate("Duplicate Student IDs after planned changes");
            break;
        }
    }

    if (unresolvedStudentIds.size) {
        addConflict("Unmatched Student records have incomplete identifiers.");
        addPossibleDuplicate(
            "Unmatched Student records with incomplete identifiers",
            unresolvedStudentIds.size
        );
    }

    const unresolvedIdentifierCounts = {
        missingEmailOnly: 0,
        missingStudentIdOnly: 0,
        missingBoth: 0
    };
    for (const student of students) {
        if (!unresolvedStudentIds.has(idOf(student._id))) {
            continue;
        }

        const missingEmail = !normalizeEmail(student.email);
        const missingStudentId = !normalizeStudentId(student.studentId);

        if (missingEmail && missingStudentId) {
            unresolvedIdentifierCounts.missingBoth += 1;
        } else if (missingEmail) {
            unresolvedIdentifierCounts.missingEmailOnly += 1;
        } else if (missingStudentId) {
            unresolvedIdentifierCounts.missingStudentIdOnly += 1;
        }
    }

    const inspectedUserIds = new Set(users.map((user) => idOf(user._id)));
    const unmatchedStudentRecords = students.filter((student) => (
        !matchedStudentIds.has(idOf(student._id)) &&
        (!student.user || !inspectedUserIds.has(idOf(student.user)))
    )).length;

    return {
        operations,
        conflicts,
        report: {
            accountStatuses,
            unmatchedStudentRecords,
            unresolvedStudentRecords: unresolvedStudentIds.size,
            unresolvedIdentifierCounts,
            possibleDuplicates,
            conflicts
        }
    };
};

const printSummary = (usersCount, studentsCount, plan) => {
    const updateCount = plan.operations.filter((operation) => operation.type === "update").length;
    const createCount = plan.operations.filter((operation) => operation.type === "create").length;
    const statuses = plan.report.accountStatuses;

    console.log(`Student accounts inspected: ${usersCount}`);
    console.log(`Student records inspected: ${studentsCount}`);
    console.log(`Accounts matched without identifier conflicts: ${statuses.unambiguouslyMatched}`);
    console.log(`  Matched by normalized email: ${statuses.linkedByEmail}`);
    console.log(`  Matched by normalized Student ID: ${statuses.linkedByStudentId}`);
    console.log(`  Already linked: ${statuses.alreadyLinked}`);
    console.log(`Accounts blocked by duplicate User identifiers: ${statuses.blockedByDuplicateUserIdentifiers}`);
    console.log(`  Duplicate normalized User emails: ${statuses.blockedByDuplicateUserEmail}`);
    console.log(`  Duplicate normalized User Student IDs: ${statuses.blockedByDuplicateUserStudentId}`);
    console.log(`Existing records to link/update: ${updateCount}`);
    console.log(`Student records to create: ${createCount}`);
    console.log(`Unmatched student accounts: ${statuses.unmatched}`);
    console.log(`Ambiguous accounts requiring review: ${statuses.ambiguous}`);
    console.log(`Accounts blocked by unresolved Student records: ${statuses.blockedByUnresolvedRecord}`);
    console.log(`Unresolved existing Student identities: ${plan.report.unresolvedStudentRecords}`);
    console.log(`Unresolved records missing email only: ${plan.report.unresolvedIdentifierCounts.missingEmailOnly}`);
    console.log(`Unresolved records missing Student ID only: ${plan.report.unresolvedIdentifierCounts.missingStudentIdOnly}`);
    console.log(`Unresolved records missing both identifiers: ${plan.report.unresolvedIdentifierCounts.missingBoth}`);
    console.log(`Unmatched existing Student records: ${plan.report.unmatchedStudentRecords}`);

    const duplicateGroups = [...plan.report.possibleDuplicates.values()]
        .reduce((total, count) => total + count, 0);
    console.log(`Possible duplicate findings: ${duplicateGroups}`);

    for (const [reason, count] of plan.report.possibleDuplicates) {
        console.log(`  ${count}: ${reason}`);
    }

    const conflictCount = [...plan.conflicts.values()]
        .reduce((total, count) => total + count, 0);
    console.log(`Conflicts requiring manual review: ${conflictCount}`);
    for (const [reason, count] of plan.conflicts) {
        console.log(`  ${count}: ${reason}`);
    }
};

const run = async () => {
    require("dotenv").config();
    const applyChanges = process.argv.includes("--apply");

    if (!process.env.MONGO_URI) {
        throw new Error("MONGO_URI must be configured before running the migration.");
    }

    await mongoose.connect(process.env.MONGO_URI);

    try {
        const [users, students] = await Promise.all([
            User.find({ role: "student" })
                .select("_id email studentProfile")
                .lean(),
            Student.find({})
                .select("_id user email studentId program className rollNo phone")
                .lean()
        ]);
        const plan = createPlan(users, students);

        printSummary(users.length, students.length, plan);

        if (!applyChanges) {
            console.log("Dry run only. Pass --apply to write the planned changes.");
            return;
        }

        if (plan.conflicts.size) {
            process.exitCode = 1;
            console.log("No changes were applied because conflicts require manual review.");
            return;
        }

        for (const operation of plan.operations) {
            if (operation.type === "update") {
                const filter = { _id: operation.recordId };
                if (operation.expectedUser) {
                    filter.user = operation.expectedUser;
                } else {
                    filter.$or = [{ user: { $exists: false } }, { user: null }];
                }

                const result = await Student.updateOne(
                    filter,
                    { $set: operation.fields },
                    { runValidators: true }
                );
                if (result.matchedCount !== 1) {
                    throw new Error("A Student record changed after migration preflight.");
                }
            } else {
                await Student.create(operation.fields);
            }
        }

        await Student.collection.createIndex(
            { user: 1 },
            {
                unique: true,
                partialFilterExpression: { user: { $type: "objectId" } }
            }
        );
        await Student.collection.createIndex(
            { studentId: 1 },
            {
                unique: true,
                partialFilterExpression: { studentId: { $type: "string" } }
            }
        );

        console.log("Migration applied. No User or Student records were deleted.");
    } finally {
        await mongoose.disconnect();
    }
};

if (require.main === module) {
    run().catch((error) => {
        console.error(`Migration stopped (${error.name || "Error"}). No records were intentionally deleted.`);
        process.exitCode = 1;
    });
}

module.exports = {
    createPlan,
    normalizeEmail,
    normalizeStudentId
};
