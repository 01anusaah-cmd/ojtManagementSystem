const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const mongoose = require("mongoose");
const test = require("node:test");
const vm = require("node:vm");
const User = require("../models/User");
const Student = require("../models/Student");
const {
    CLEANUP_COLLECTIONS,
    PLAN_FILE,
    applyReviewedPlan,
    assertCollectionUnchanged,
    assertDatabaseIdentity,
    assertMongoDeploymentUnchanged,
    assertMongoHostIdentity,
    createReviewedPlan,
    formatSummary,
    parseArguments,
    readConnectedMongoHosts,
    readReviewedPlan,
    run,
    validateReviewedPlan
} = require("../scripts/cleanupDemoData");

const workspaceRoot = path.resolve(__dirname, "..", "..");
const databaseName = "ojt_cleanup_test";
const expectedMongoHost = "mongo-a.example.test";
const connectedHosts = [
    "mongo-a.example.test:27017",
    "mongo-b.example.test:27017"
];
const studentId = "a".repeat(24);
const userId = "b".repeat(24);

const makeRecords = () => ({
    students: [{ _id: studentId, sampleField: "student-demo-sentinel" }],
    users: [{ _id: userId, role: "teacher", sampleField: "user-demo-sentinel" }]
});

const makePlan = () => createReviewedPlan(
    databaseName,
    expectedMongoHost,
    connectedHosts,
    makeRecords(),
    "2026-11-27T00:00:00.000Z"
);

const makeModel = (records, calls, name) => ({
    find(filter) {
        assert.deepEqual(filter, {});
        const query = {
            session() {
                return this;
            },
            async lean() {
                return records;
            }
        };
        return query;
    },
    async deleteMany(filter, options) {
        calls.push({ name, filter, options });
        return { deletedCount: filter._id.$in.length };
    }
});

const makeConnection = (transaction) => ({
    async startSession() {
        return {
            withTransaction: transaction,
            async endSession() {}
        };
    }
});

const loadFrontendInitialState = (relativePath) => {
    const source = fs.readFileSync(
        path.join(workspaceRoot, relativePath),
        "utf8"
    );
    const functionMatch = source.match(/function seedState\(\)\s*\{[\s\S]*?\n\}/);
    assert.ok(functionMatch, `${relativePath} should define its initial state`);
    return vm.runInNewContext(`${functionMatch[0]}; seedState();`);
};

test("planner is database-free and preserves the existing schemas", () => {
    assert.equal(mongoose.connection.readyState, 0);
    assert.ok(User.schema.path("password"));
    assert.ok(Student.schema.path("user"));

    const plan = makePlan();

    assert.equal(mongoose.connection.readyState, 0);
    assert.deepEqual(CLEANUP_COLLECTIONS, ["students", "users"]);
    assert.deepEqual(
        CLEANUP_COLLECTIONS.map((collection) => plan.collections[collection].count),
        [1, 1]
    );
});

test("reviewed plans contain IDs and fingerprints, not document fields", () => {
    const plan = makePlan();
    const serialized = JSON.stringify(plan);

    assert.deepEqual(plan.collections.students.ids, [studentId]);
    assert.deepEqual(plan.collections.users.ids, [userId]);
    assert.match(plan.planFingerprint, /^[a-f0-9]{64}$/);
    assert.doesNotMatch(serialized, /student-demo-sentinel|user-demo-sentinel/);
});

test("database identity mismatches fail closed", () => {
    assert.throws(
        () => assertDatabaseIdentity(databaseName, "unexpected_database", databaseName),
        /does not match/
    );
    assert.throws(
        () => assertDatabaseIdentity(databaseName, databaseName, "old_database"),
        /does not match/
    );
    assert.doesNotThrow(
        () => assertDatabaseIdentity(databaseName, databaseName, databaseName)
    );
});

test("expected MongoDB host must match the connected deployment and reviewed plan", () => {
    assert.doesNotThrow(
        () => assertMongoHostIdentity(
            expectedMongoHost,
            connectedHosts,
            expectedMongoHost
        )
    );
    assert.doesNotThrow(
        () => assertMongoHostIdentity(
            "MONGO-A.EXAMPLE.TEST",
            connectedHosts,
            "MONGO-A.EXAMPLE.TEST"
        )
    );
    assert.throws(
        () => assertMongoHostIdentity(
            "other.example.test",
            connectedHosts,
            "other.example.test"
        ),
        /does not match/
    );
    assert.throws(
        () => assertMongoHostIdentity(
            expectedMongoHost,
            connectedHosts,
            "other.example.test"
        ),
        /does not match/
    );
});

test("MongoDB deployment host snapshot must remain unchanged after review", () => {
    assert.doesNotThrow(
        () => assertMongoDeploymentUnchanged(
            connectedHosts,
            [...connectedHosts].reverse()
        )
    );
    assert.throws(
        () => assertMongoDeploymentUnchanged(
            connectedHosts,
            ["different.example.test:27017"]
        ),
        /differs from the reviewed plan/
    );
});

test("connected host identities are read from MongoDB topology metadata without connecting", async () => {
    const connection = {
        db: {
            admin() {
                return {
                    async command(command) {
                        assert.deepEqual(command, { hello: 1 });
                        return {
                            hosts: ["mongo-a.example.test:27017"],
                            passives: ["mongo-b.example.test:27017"],
                            me: "mongo-a.example.test:27017"
                        };
                    }
                };
            }
        },
        client: {
            topology: {
                description: {
                    servers: new Map([
                        ["mongo-a.example.test:27017", {}],
                        ["mongo-c.example.test:27017", {}]
                    ])
                }
            }
        },
        host: "mongo-a.example.test",
        port: 27017
    };

    assert.deepEqual(
        await readConnectedMongoHosts(connection),
        [
            "mongo-a.example.test:27017",
            "mongo-b.example.test:27017",
            "mongo-c.example.test:27017"
        ]
    );
    assert.equal(mongoose.connection.readyState, 0);
});

test("reviewed plan fingerprint must match both its contents and confirmation", () => {
    const plan = makePlan();
    assert.doesNotThrow(
        () => validateReviewedPlan(
            plan,
            databaseName,
            expectedMongoHost,
            plan.planFingerprint
        )
    );
    assert.throws(
        () => validateReviewedPlan(
            plan,
            databaseName,
            expectedMongoHost,
            "0".repeat(64)
        ),
        /does not match the confirmation/
    );
    assert.throws(
        () => validateReviewedPlan(
            plan,
            "another_database",
            expectedMongoHost,
            plan.planFingerprint
        ),
        /does not match/
    );
    assert.throws(
        () => validateReviewedPlan(
            plan,
            databaseName,
            "other.example.test",
            plan.planFingerprint
        ),
        /does not match/
    );
});

test("added or removed documents make a reviewed collection snapshot stale", () => {
    const plan = makePlan();
    const planned = plan.collections.students;

    assert.throws(
        () => assertCollectionUnchanged(planned, []),
        /changed since the reviewed plan/
    );
    assert.throws(
        () => assertCollectionUnchanged(planned, [
            ...makeRecords().students,
            { _id: "c".repeat(24), sampleField: "new-record" }
        ]),
        /changed since the reviewed plan/
    );
});

test("changed document contents make a reviewed collection snapshot stale", () => {
    const plan = makePlan();
    assert.throws(
        () => assertCollectionUnchanged(
            plan.collections.students,
            [{ _id: studentId, sampleField: "changed-value" }]
        ),
        /changed since the reviewed plan/
    );
});

test("missing reviewed plan is reported without a database connection", () => {
    const missingPath = path.join(
        os.tmpdir(),
        `cleanup-plan-missing-${process.pid}-${Date.now()}.json`
    );
    assert.equal(fs.existsSync(missingPath), false);
    assert.throws(
        () => readReviewedPlan(missingPath),
        /Run a dry run first/
    );
    assert.equal(mongoose.connection.readyState, 0);
});

test("dry-run summary reports collection counts and plan fingerprint only", () => {
    const plan = makePlan();
    const summary = formatSummary(plan, "DRY RUN");
    assert.match(summary, /students: 1/);
    assert.match(summary, /users: 1/);
    assert.match(summary, new RegExp(plan.planFingerprint));
    assert.doesNotMatch(summary, /student-demo-sentinel|user-demo-sentinel|@/);
});

test("both existing confirmations and reviewed-plan confirmation are required", () => {
    const identityArgs = [
        "--expected-database",
        databaseName,
        "--expected-mongo-host",
        expectedMongoHost
    ];
    assert.deepEqual(parseArguments([
        ...identityArgs
    ]).apply, false);
    assert.throws(
        () => parseArguments([...identityArgs, "--apply"]),
        /confirm-demo-data-cleanup/
    );
    assert.throws(
        () => parseArguments([
            ...identityArgs,
            "--apply",
            "--confirm-demo-data-cleanup"
        ]),
        /confirm-no-writers/
    );
    assert.throws(
        () => parseArguments([
            ...identityArgs,
            "--apply",
            "--confirm-demo-data-cleanup",
            "--confirm-no-writers"
        ]),
        /confirm-reviewed-plan/
    );
    assert.equal(
        parseArguments([
            ...identityArgs,
            "--apply",
            "--confirm-demo-data-cleanup",
            "--confirm-no-writers",
            "--confirm-reviewed-plan",
            "c".repeat(64)
        ]).apply,
        true
    );
});

test("invalid confirmations are rejected before any database connection", async () => {
    const originalConnect = mongoose.connect;
    let connectCalled = false;
    mongoose.connect = async () => {
        connectCalled = true;
        throw new Error("Unexpected connection attempt");
    };

    try {
        await assert.rejects(
            run([
                "--expected-database",
                databaseName,
                "--expected-mongo-host",
                expectedMongoHost,
                "--apply"
            ]),
            /confirm-demo-data-cleanup/
        );
        await assert.rejects(
            run([
                "--expected-database",
                databaseName,
                "--expected-mongo-host",
                expectedMongoHost,
                "--apply",
                "--confirm-demo-data-cleanup"
            ]),
            /confirm-no-writers/
        );
        await assert.rejects(
            run([
                "--expected-database",
                databaseName,
                "--expected-mongo-host",
                expectedMongoHost,
                "--apply",
                "--confirm-demo-data-cleanup",
                "--confirm-no-writers"
            ]),
            /confirm-reviewed-plan/
        );
        assert.equal(connectCalled, false);
        assert.equal(mongoose.connection.readyState, 0);
    } finally {
        mongoose.connect = originalConnect;
    }
});

test("transaction deletes only reviewed IDs and preserves dependency order", async () => {
    const plan = makePlan();
    const records = makeRecords();
    const calls = [];
    const models = {
        Student: makeModel(records.students, calls, "students"),
        User: makeModel(records.users, calls, "users")
    };
    const connection = makeConnection(async (callback) => callback());

    await applyReviewedPlan(plan, connection, models);

    assert.deepEqual(
        calls.map(({ name, filter }) => ({
            name,
            ids: filter._id.$in.map((id) => id.toString())
        })),
        [
            { name: "students", ids: [studentId] },
            { name: "users", ids: [userId] }
        ]
    );
    assert.ok(calls.every(({ options }) => options.session));
});

test("stale records abort the transaction before any deletion", async () => {
    const plan = makePlan();
    const calls = [];
    const records = makeRecords();
    records.students[0].sampleField = "changed";
    const models = {
        Student: makeModel(records.students, calls, "students"),
        User: makeModel(records.users, calls, "users")
    };
    let transactionStarted = false;
    const connection = makeConnection(async (callback) => {
        transactionStarted = true;
        return callback();
    });

    await assert.rejects(
        applyReviewedPlan(plan, connection, models),
        /changed since the reviewed plan/
    );
    assert.equal(transactionStarted, true);
    assert.equal(calls.length, 0);
});

test("unavailable transactions fail without a non-transactional fallback", async () => {
    const plan = makePlan();
    let deleteCalled = false;
    let sessionEnded = false;
    const connection = {
        async startSession() {
            return {
                async withTransaction() {
                    const error = new Error(
                        "Transaction numbers are only allowed on a replica set member or mongos"
                    );
                    error.code = 20;
                    throw error;
                },
                async endSession() {
                    sessionEnded = true;
                }
            };
        }
    };
    const models = {
        Student: {
            async deleteMany() {
                deleteCalled = true;
            }
        },
        User: {
            async deleteMany() {
                deleteCalled = true;
            }
        }
    };

    await assert.rejects(
        applyReviewedPlan(plan, connection, models),
        /transactions are unavailable/
    );
    assert.equal(deleteCalled, false);
    assert.equal(sessionEnded, true);
});

test("a failure during transactional User deletion propagates without fallback", async () => {
    const plan = makePlan();
    const records = makeRecords();
    const calls = [];
    const studentModel = makeModel(records.students, calls, "students");
    const userModel = makeModel(records.users, calls, "users");
    userModel.deleteMany = async () => {
        calls.push({ name: "users", failed: true });
        throw new Error("simulated transactional delete failure");
    };
    let transactionAborted = false;
    const connection = makeConnection(async (callback) => {
        try {
            await callback();
        } catch (error) {
            transactionAborted = true;
            throw error;
        }
    });

    await assert.rejects(
        applyReviewedPlan(plan, connection, {
            Student: studentModel,
            User: userModel
        }),
        /cleanup transaction failed/
    );
    assert.deepEqual(calls.map((call) => call.name), ["students", "users"]);
    assert.equal(transactionAborted, true);
});

test("both frontend implementations initialize without demo records", () => {
    for (const relativePath of ["Frontend/index.html", "Frontend/script.js"]) {
        const state = loadFrontendInitialState(relativePath);
        assert.deepEqual(Array.from(state.users), []);
        assert.deepEqual(Object.keys(state.studentData), []);
        assert.equal(state.settings.requiredHours, 0);
        assert.deepEqual(Array.from(state.settings.templates), []);
        assert.deepEqual(JSON.parse(JSON.stringify(state.settings.deadlines)), {
            requirements: "",
            dtrSubmission: ""
        });
    }

    const activePage = fs.readFileSync(
        path.join(workspaceRoot, "Frontend", "index.html"),
        "utf8"
    );
    assert.doesNotMatch(activePage, /studentAnnouncement\(["']/);
    assert.doesNotMatch(activePage, /studentEvent\(["']/);
    assert.doesNotMatch(activePage, /sampleCounts/);
});

test("generated plan file path is excluded from Git", () => {
    const ignoreRules = fs.readFileSync(
        path.join(workspaceRoot, ".gitignore"),
        "utf8"
    );
    const relativePlanPath = path.relative(workspaceRoot, PLAN_FILE).replace(/\\/g, "/");
    assert.match(ignoreRules, new RegExp(relativePlanPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});
