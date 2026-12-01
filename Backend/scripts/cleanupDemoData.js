const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const mongoose = require("mongoose");
const User = require("../models/User");
const Student = require("../models/Student");

const PLAN_VERSION = 2;
const PLAN_FILE = path.join(__dirname, ".cleanup-demo-data-plan.json");
const targets = Object.freeze([
    { collection: Student.collection.name, model: Student },
    { collection: User.collection.name, model: User }
]);
const CLEANUP_COLLECTIONS = Object.freeze(
    targets.map((target) => target.collection)
);

class CleanupError extends Error {
    constructor(message, code) {
        super(message);
        this.name = "CleanupError";
        this.code = code;
    }
}

const canonicalize = (value) => {
    if (value === null || typeof value !== "object") {
        return value;
    }
    if (value instanceof Date) {
        return { $date: value.toISOString() };
    }
    if (Buffer.isBuffer(value)) {
        return { $buffer: value.toString("base64") };
    }
    if (
        value._bsontype === "ObjectId" &&
        typeof value.toHexString === "function"
    ) {
        return { $objectId: value.toHexString() };
    }
    if (Array.isArray(value)) {
        return value.map(canonicalize);
    }

    const result = {};
    for (const key of Object.keys(value).sort()) {
        result[key] = canonicalize(value[key]);
    }
    return result;
};

const fingerprint = (value) => crypto
    .createHash("sha256")
    .update(JSON.stringify(canonicalize(value)))
    .digest("hex");

const idString = (id) => {
    if (id && typeof id.toHexString === "function") {
        return id.toHexString();
    }
    return String(id);
};

const canonicalHostList = (hosts) => [...new Set(
    hosts
        .filter((host) => typeof host === "string" && host.trim())
        .map(normalizeHost)
)].sort();

const createCollectionSnapshot = (records) => {
    if (!Array.isArray(records)) {
        throw new TypeError("Collection records must be an array.");
    }

    const sortedRecords = [...records].sort((left, right) => (
        idString(left._id).localeCompare(idString(right._id))
    ));
    const ids = sortedRecords.map((record) => {
        if (!record || record._id === undefined || record._id === null) {
            throw new TypeError("Every cleanup record must have an ID.");
        }
        return idString(record._id);
    });

    return {
        count: ids.length,
        ids,
        fingerprint: fingerprint(sortedRecords)
    };
};

const createReviewedPlan = (
    databaseName,
    mongoHost,
    connectedHosts,
    recordsByCollection,
    createdAt = new Date().toISOString()
) => {
    if (typeof databaseName !== "string" || !databaseName.trim()) {
        throw new TypeError("An expected database name is required.");
    }
    if (typeof mongoHost !== "string" || !mongoHost.trim()) {
        throw new TypeError("An expected MongoDB host is required.");
    }
    if (!Array.isArray(connectedHosts) || !connectedHosts.length) {
        throw new TypeError("Connected MongoDB host identities are required.");
    }
    assertMongoHostIdentity(mongoHost, connectedHosts, mongoHost);

    const collections = {};
    for (const collection of CLEANUP_COLLECTIONS) {
        collections[collection] = createCollectionSnapshot(
            recordsByCollection[collection]
        );
    }

    const planBody = {
        version: PLAN_VERSION,
        databaseName,
        mongoHost,
        connectedHosts: canonicalHostList(connectedHosts),
        createdAt,
        collections
    };

    return {
        ...planBody,
        planFingerprint: fingerprint(planBody)
    };
};

const normalizeHost = (host) => host.trim().toLowerCase().replace(/\.$/, "");

const hostWithoutPort = (address) => {
    if (address.startsWith("[")) {
        const closingBracket = address.indexOf("]");
        return closingBracket === -1
            ? address
            : address.slice(1, closingBracket);
    }

    const firstColon = address.indexOf(":");
    const lastColon = address.lastIndexOf(":");
    return firstColon !== -1 && firstColon === lastColon
        ? address.slice(0, firstColon)
        : address;
};

const assertMongoHostIdentity = (expectedHost, connectedHosts, planHost) => {
    if (
        typeof expectedHost !== "string" ||
        !expectedHost.trim() ||
        planHost !== expectedHost ||
        !Array.isArray(connectedHosts)
    ) {
        throw new CleanupError(
            "The connected MongoDB host or reviewed plan does not match --expected-mongo-host. No cleanup was applied.",
            "MONGO_HOST_MISMATCH"
        );
    }

    const expected = normalizeHost(expectedHost);
    const matchesConnectedHost = connectedHosts.some((address) => {
        if (typeof address !== "string" || !address.trim()) {
            return false;
        }
        const actual = normalizeHost(address);
        return actual === expected || normalizeHost(hostWithoutPort(actual)) === expected;
    });

    if (!matchesConnectedHost) {
        throw new CleanupError(
            "The connected MongoDB host does not match --expected-mongo-host. No cleanup was applied.",
            "MONGO_HOST_MISMATCH"
        );
    }
};

const assertMongoDeploymentUnchanged = (plannedHosts, connectedHosts) => {
    const planned = Array.isArray(plannedHosts)
        ? canonicalHostList(plannedHosts)
        : [];
    const connected = Array.isArray(connectedHosts)
        ? canonicalHostList(connectedHosts)
        : [];

    if (
        !planned.length ||
        planned.length !== connected.length ||
        planned.some((host, index) => host !== connected[index])
    ) {
        throw new CleanupError(
            "The connected MongoDB deployment differs from the reviewed plan. No cleanup was applied.",
            "MONGO_DEPLOYMENT_CHANGED"
        );
    }
};

const readConnectedMongoHosts = async (connection) => {
    let hello;
    try {
        hello = await connection.db.admin().command({ hello: 1 });
    } catch (error) {
        throw new CleanupError(
            "Unable to verify the connected MongoDB host identity.",
            "MONGO_HOST_UNAVAILABLE"
        );
    }

    const hosts = [
        ...(Array.isArray(hello.hosts) ? hello.hosts : []),
        ...(Array.isArray(hello.passives) ? hello.passives : []),
        ...(Array.isArray(hello.arbiters) ? hello.arbiters : [])
    ];
    if (typeof hello.me === "string") {
        hosts.push(hello.me);
    }

    const topologyServers = connection.client &&
        connection.client.topology &&
        connection.client.topology.description &&
        connection.client.topology.description.servers;
    if (topologyServers && typeof topologyServers.keys === "function") {
        hosts.push(...topologyServers.keys());
    }

    if (connection.host) {
        hosts.push(connection.port
            ? `${connection.host}:${connection.port}`
            : connection.host);
    }

    return [...new Set(hosts)];
};

const assertDatabaseIdentity = (expectedName, connectedName, planName) => {
    if (
        typeof expectedName !== "string" ||
        !expectedName.trim() ||
        connectedName !== expectedName ||
        (planName !== undefined && planName !== expectedName)
    ) {
        throw new CleanupError(
            "The connected database or reviewed plan does not match --expected-database. No cleanup was applied.",
            "DATABASE_IDENTITY_MISMATCH"
        );
    }
};

const assertCollectionUnchanged = (plannedSnapshot, currentRecords) => {
    const currentSnapshot = createCollectionSnapshot(currentRecords);
    const sameIds = (
        plannedSnapshot.ids.length === currentSnapshot.ids.length &&
        plannedSnapshot.ids.every((id, index) => id === currentSnapshot.ids[index])
    );

    if (
        plannedSnapshot.count !== currentSnapshot.count ||
        !sameIds ||
        plannedSnapshot.fingerprint !== currentSnapshot.fingerprint
    ) {
        throw new CleanupError(
            "Database records changed since the reviewed plan was generated. No cleanup was applied.",
            "STALE_PLAN"
        );
    }
};

const validateReviewedPlan = (
    plan,
    expectedDatabase,
    expectedMongoHost,
    confirmedFingerprint
) => {
    if (
        !plan ||
        typeof plan !== "object" ||
        plan.version !== PLAN_VERSION ||
        typeof plan.databaseName !== "string" ||
        typeof plan.mongoHost !== "string" ||
        !Array.isArray(plan.connectedHosts) ||
        typeof plan.createdAt !== "string" ||
        !plan.collections ||
        typeof plan.collections !== "object"
    ) {
        throw new CleanupError("The reviewed cleanup plan is invalid.", "INVALID_PLAN");
    }

    const { planFingerprint, ...planBody } = plan;
    if (
        !/^[a-f0-9]{64}$/i.test(planFingerprint || "") ||
        fingerprint(planBody) !== planFingerprint ||
        confirmedFingerprint !== planFingerprint
    ) {
        throw new CleanupError(
            "The reviewed plan fingerprint is invalid or does not match the confirmation.",
            "PLAN_FINGERPRINT_MISMATCH"
        );
    }

    assertDatabaseIdentity(expectedDatabase, expectedDatabase, plan.databaseName);
    if (plan.mongoHost !== expectedMongoHost) {
        throw new CleanupError(
            "The reviewed plan host does not match --expected-mongo-host.",
            "MONGO_HOST_MISMATCH"
        );
    }
    assertMongoHostIdentity(
        expectedMongoHost,
        plan.connectedHosts,
        plan.mongoHost
    );
    if (
        !plan.connectedHosts.length ||
        plan.connectedHosts.some((host) => (
            typeof host !== "string" ||
            normalizeHost(host) !== host ||
            !host.trim()
        ))
    ) {
        throw new CleanupError(
            "The reviewed plan contains an invalid MongoDB host snapshot.",
            "INVALID_PLAN_HOSTS"
        );
    }

    const collectionNames = Object.keys(plan.collections).sort();
    if (
        collectionNames.length !== CLEANUP_COLLECTIONS.length ||
        collectionNames.some((name, index) => name !== [...CLEANUP_COLLECTIONS].sort()[index])
    ) {
        throw new CleanupError(
            "The reviewed plan has an unexpected collection scope.",
            "INVALID_PLAN_SCOPE"
        );
    }

    for (const collection of CLEANUP_COLLECTIONS) {
        const snapshot = plan.collections[collection];
        if (
            !snapshot ||
            !Number.isSafeInteger(snapshot.count) ||
            snapshot.count < 0 ||
            !Array.isArray(snapshot.ids) ||
            snapshot.ids.length !== snapshot.count ||
            !/^[a-f0-9]{64}$/i.test(snapshot.fingerprint || "") ||
            snapshot.ids.some((id) => !/^[a-f0-9]{24}$/i.test(id)) ||
            new Set(snapshot.ids).size !== snapshot.ids.length
        ) {
            throw new CleanupError(
                "The reviewed plan contains an invalid collection snapshot.",
                "INVALID_PLAN_SNAPSHOT"
            );
        }
    }

    return plan;
};

const parseArguments = (args) => {
    const options = {
        apply: false,
        confirmCleanup: false,
        confirmNoWriters: false,
        expectedDatabase: null,
        expectedMongoHost: null,
        confirmedFingerprint: null
    };
    const seen = new Set();
    const valueFlags = new Set([
        "--expected-database",
        "--expected-mongo-host",
        "--confirm-reviewed-plan"
    ]);

    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index];
        if (seen.has(argument)) {
            throw new Error("Cleanup options must not be repeated.");
        }
        seen.add(argument);

        if (argument === "--apply") {
            options.apply = true;
        } else if (argument === "--confirm-demo-data-cleanup") {
            options.confirmCleanup = true;
        } else if (argument === "--confirm-no-writers") {
            options.confirmNoWriters = true;
        } else if (valueFlags.has(argument)) {
            const value = args[index + 1];
            if (!value || value.startsWith("--")) {
                throw new Error(`${argument} requires a value.`);
            }
            options[argument === "--expected-database"
                ? "expectedDatabase"
                : argument === "--expected-mongo-host"
                    ? "expectedMongoHost"
                    : "confirmedFingerprint"] = value;
            index += 1;
        } else {
            throw new Error("Unsupported cleanup option.");
        }
    }

    if (!options.expectedDatabase || !options.expectedDatabase.trim()) {
        throw new Error("--expected-database is required.");
    }
    if (!options.expectedMongoHost || !options.expectedMongoHost.trim()) {
        throw new Error("--expected-mongo-host is required.");
    }

    if (options.apply) {
        if (!options.confirmCleanup) {
            throw new Error("--apply requires --confirm-demo-data-cleanup.");
        }
        if (!options.confirmNoWriters) {
            throw new Error("--apply requires --confirm-no-writers.");
        }
        if (!/^[a-f0-9]{64}$/i.test(options.confirmedFingerprint || "")) {
            throw new Error(
                "--apply requires --confirm-reviewed-plan with the reviewed plan fingerprint."
            );
        }
    } else if (
        options.confirmCleanup ||
        options.confirmNoWriters ||
        options.confirmedFingerprint
    ) {
        throw new Error("Apply confirmation options require --apply.");
    }

    return options;
};

const formatSummary = (plan, mode) => [
    `Mode: ${mode}`,
    "Counts by collection:",
    ...CLEANUP_COLLECTIONS.map(
        (collection) => `  ${collection}: ${plan.collections[collection].count}`
    ),
    `Reviewed plan fingerprint: ${plan.planFingerprint}`
].join("\n");

const writeReviewedPlan = (plan) => {
    const temporaryPath = `${PLAN_FILE}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`;
    let fileDescriptor;
    let temporaryFileCreated = false;
    try {
        if (fs.existsSync(PLAN_FILE) && fs.lstatSync(PLAN_FILE).isSymbolicLink()) {
            throw new CleanupError(
                "The local cleanup plan path must not be a symbolic link.",
                "UNSAFE_PLAN_PATH"
            );
        }
        fileDescriptor = fs.openSync(temporaryPath, "wx", 0o600);
        temporaryFileCreated = true;
        fs.writeFileSync(fileDescriptor, JSON.stringify(plan, null, 2), "utf8");
        fs.closeSync(fileDescriptor);
        fileDescriptor = undefined;
        fs.renameSync(temporaryPath, PLAN_FILE);
        temporaryFileCreated = false;
    } catch (error) {
        if (error instanceof CleanupError) {
            throw error;
        }
        throw new CleanupError(
            "Could not safely save the cleanup plan locally.",
            "PLAN_WRITE_FAILED"
        );
    } finally {
        if (fileDescriptor !== undefined) {
            fs.closeSync(fileDescriptor);
        }
        if (temporaryFileCreated && fs.existsSync(temporaryPath)) {
            fs.unlinkSync(temporaryPath);
        }
    }
};

const readReviewedPlan = (planPath = PLAN_FILE) => {
    let contents;
    try {
        contents = fs.readFileSync(planPath, "utf8");
    } catch (error) {
        if (error.code === "ENOENT") {
            throw new CleanupError(
                "No reviewed cleanup plan exists. Run a dry run first.",
                "MISSING_PLAN"
            );
        }
        throw new CleanupError(
            "Could not read the local cleanup plan.",
            "PLAN_READ_FAILED"
        );
    }

    try {
        return JSON.parse(contents);
    } catch (error) {
        throw new CleanupError("The local cleanup plan is not valid JSON.", "INVALID_PLAN");
    }
};

const readAllRecords = async (model, session) => {
    const query = model.find({});
    if (session) {
        query.session(session);
    }
    return query.lean();
};

const isTransactionUnavailable = (error) => {
    const message = `${error && error.message || ""} ${error && error.codeName || ""}`;
    return (
        (error && [20, 303].includes(error.code)) ||
        /Transaction numbers are only allowed|transactions? (?:are )?not supported|replica set member or mongos/i.test(message)
    );
};

const applyReviewedPlan = async (plan, connection, models = { Student, User }) => {
    const session = await connection.startSession();
    try {
        await session.withTransaction(async () => {
            for (const { collection, model } of targets) {
                const currentRecords = await readAllRecords(models[model.modelName], session);
                assertCollectionUnchanged(
                    plan.collections[collection],
                    currentRecords
                );
            }

            for (const { collection, model } of targets) {
                const ids = plan.collections[collection].ids.map(
                    (id) => new mongoose.Types.ObjectId(id)
                );
                if (!ids.length) {
                    continue;
                }

                const result = await models[model.modelName].deleteMany(
                    { _id: { $in: ids } },
                    { session }
                );
                if (result.deletedCount !== ids.length) {
                    throw new CleanupError(
                        "A collection changed during cleanup. The transaction was aborted.",
                        "CONCURRENT_CHANGE"
                    );
                }
            }
        });
    } catch (error) {
        if (error instanceof CleanupError) {
            throw error;
        }
        if (isTransactionUnavailable(error)) {
            throw new CleanupError(
                "MongoDB transactions are unavailable. No non-transactional cleanup was attempted; use a replica set or mongos.",
                "TRANSACTION_UNAVAILABLE"
            );
        }
        throw new CleanupError(
            "The cleanup transaction failed. Inspect database state before retrying.",
            "TRANSACTION_FAILED"
        );
    } finally {
        await session.endSession();
    }
};

const run = async (args = process.argv.slice(2)) => {
    const options = parseArguments(args);
    let reviewedPlan;

    if (options.apply) {
        reviewedPlan = validateReviewedPlan(
            readReviewedPlan(),
            options.expectedDatabase,
            options.expectedMongoHost,
            options.confirmedFingerprint
        );
    }

    require("dotenv").config();
    if (!process.env.MONGO_URI) {
        throw new CleanupError(
            "MONGO_URI must be configured before running cleanup.",
            "MISSING_MONGO_URI"
        );
    }

    try {
        await mongoose.connect(process.env.MONGO_URI);
        assertDatabaseIdentity(
            options.expectedDatabase,
            mongoose.connection.name,
            reviewedPlan && reviewedPlan.databaseName
        );
        const connectedHosts = await readConnectedMongoHosts(mongoose.connection);
        assertMongoHostIdentity(
            options.expectedMongoHost,
            connectedHosts,
            reviewedPlan && reviewedPlan.mongoHost
                ? reviewedPlan.mongoHost
                : options.expectedMongoHost
        );

        if (options.apply) {
            assertMongoDeploymentUnchanged(
                reviewedPlan.connectedHosts,
                connectedHosts
            );
            console.log("Applying reviewed records transactionally; all database writers must remain stopped.");
            await applyReviewedPlan(reviewedPlan, mongoose.connection);
            console.log(formatSummary(reviewedPlan, "APPLY"));
            console.log("Cleanup completed using the reviewed transaction plan.");
            return;
        }

        const [studentRecords, userRecords] = await Promise.all([
            readAllRecords(Student),
            readAllRecords(User)
        ]);
        assertMongoHostIdentity(
            options.expectedMongoHost,
            connectedHosts,
            options.expectedMongoHost
        );
        const plan = createReviewedPlan(
            options.expectedDatabase,
            options.expectedMongoHost,
            connectedHosts,
            {
                students: studentRecords,
                users: userRecords
            }
        );
        writeReviewedPlan(plan);
        console.log(formatSummary(plan, "DRY RUN"));
        console.log("Reviewed plan saved locally; no database records were changed.");
    } catch (error) {
        if (error instanceof CleanupError) {
            throw error;
        }
        throw new CleanupError(
            "Cleanup stopped due to a database or file error. Inspect state before retrying.",
            "CLEANUP_FAILED"
        );
    } finally {
        if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();
        }
    }
};

if (require.main === module) {
    run().catch((error) => {
        console.error(
            error instanceof CleanupError
                ? `Cleanup stopped: ${error.message}`
                : "Cleanup stopped due to an unexpected error. Inspect state before retrying."
        );
        process.exitCode = 1;
    });
}

module.exports = {
    CLEANUP_COLLECTIONS,
    PLAN_FILE,
    applyReviewedPlan,
    assertCollectionUnchanged,
    assertDatabaseIdentity,
    assertMongoDeploymentUnchanged,
    assertMongoHostIdentity,
    createCollectionSnapshot,
    createReviewedPlan,
    formatSummary,
    parseArguments,
    readConnectedMongoHosts,
    readReviewedPlan,
    run,
    validateReviewedPlan
};
