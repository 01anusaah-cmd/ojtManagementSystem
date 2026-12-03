const assert = require("node:assert/strict");
const test = require("node:test");
const Company = require("../models/Company");
const Placement = require("../models/Placement");
const {
    createCompanyControllers,
    validateCompanyInput
} = require("../controllers/companyControllers");
const {
    createPlacementControllers,
    validatePlacementInput
} = require("../controllers/placementControllers");
const protect = require("../middleware/authMiddleware");
const companyRouter = require("../routes/companyRoutes");
const placementRouter = require("../routes/placementRoutes");

const userId = "a".repeat(24);
const studentId = "b".repeat(24);
const companyId = "c".repeat(24);
const placementId = "d".repeat(24);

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
    session() {
        return this;
    },
    select() {
        return Promise.resolve(value);
    },
    populate() {
        return this;
    },
    sort() {
        return this;
    },
    lean() {
        return Promise.resolve(value);
    }
});

const companyInput = {
    name: "Northwind Internship Office",
    address: "100 Main Street",
    supervisor: "Casey Lee",
    contact: "casey@example.test"
};
const placementInput = {
    studentId,
    companyId,
    startDate: "2026-12-01"
};

const createPlacementHarness = (currentPlacement, { matchedCount = 1 } = {}) => {
    const calls = { updates: [], creates: [] };
    const controllers = createPlacementControllers({
        connection: {
            async startSession() {
                return {
                    async withTransaction(callback) {
                        return callback(this);
                    },
                    async endSession() {}
                };
            }
        },
        StudentModel: {
            findOne: () => queryFor({ _id: studentId })
        },
        CompanyModel: {
            findOne: () => queryFor({
                _id: companyId,
                supervisor: "Company Supervisor",
                contact: "company@example.test"
            })
        },
        PlacementModel: {
            findOne: () => queryFor(currentPlacement),
            async updateOne(filter, update, options) {
                calls.updates.push({ filter, update, options });
                return { matchedCount };
            },
            async create(records, options) {
                calls.creates.push({ records, options });
                return [{ _id: "e".repeat(24), ...records[0] }];
            }
        }
    });

    return { controllers, calls };
};

test("company validation requires bounded known text fields", () => {
    assert.deepEqual(validateCompanyInput(companyInput).value, companyInput);
    assert.match(validateCompanyInput({ ...companyInput, extra: true }).error, /Provide name/);
    assert.match(validateCompanyInput({ ...companyInput, name: " " }).error, /name/);
    assert.match(validateCompanyInput({ name: companyInput.name }, { partial: true }).value.name, /Northwind/);
});

test("company model has creator reference, timestamps, and no hard-delete API", async () => {
    assert.equal(Company.schema.path("createdBy").options.ref, "User");
    assert.equal(Company.schema.options.timestamps, true);

    let update;
    const controllers = createCompanyControllers({
        CompanyModel: {
            findOneAndUpdate: async (_filter, updateValue) => {
                update = updateValue;
                return { _id: companyId, isActive: false };
            }
        }
    });
    const response = makeResponse();

    await controllers.deactivateCompany({ params: { id: companyId } }, response);

    assert.equal(response.statusCode, 200);
    assert.equal(update.$set.isActive, false);
    assert.ok(update.$set.deactivatedAt instanceof Date);
    assert.equal(typeof controllers.deleteCompany, "undefined");
});

test("company creation binds the authenticated teacher as creator", async () => {
    let created;
    const controllers = createCompanyControllers({
        CompanyModel: {
            async create(record) {
                created = record;
                return { _id: companyId, ...record };
            }
        }
    });
    const response = makeResponse();

    await controllers.createCompany(
        { user: { id: userId }, body: companyInput },
        response
    );

    assert.equal(response.statusCode, 201);
    assert.equal(created.createdBy, userId);
    assert.equal(created.name, companyInput.name);
});

test("placement validation rejects client ownership/status fields and invalid dates", () => {
    assert.deepEqual(validatePlacementInput(placementInput).value, placementInput);
    assert.match(
        validatePlacementInput({ ...placementInput, status: "completed" }).error,
        /optional supervisor/
    );
    assert.match(
        validatePlacementInput({ ...placementInput, startDate: "2026-02-30" }).error,
        /YYYY-MM-DD/
    );
    assert.match(
        validatePlacementInput({ status: "completed" }, { partial: true }).error,
        /valid YYYY-MM-DD endDate/
    );
    assert.match(
        validatePlacementInput({ status: "active" }, { partial: true }).error,
        /only be ended as completed/
    );
    assert.match(
        validatePlacementInput({ ...placementInput, confirmTransfer: "true" }).error,
        /confirmTransfer must be a boolean/
    );
    assert.match(
        validatePlacementInput({
            ...placementInput,
            expectedActivePlacementId: "not-an-object-id"
        }).error,
        /expectedActivePlacementId/
    );
});

test("placement model enforces active uniqueness and valid history dates", async () => {
    const activeUniqueIndex = Placement.schema.indexes().find(
        ([keys, options]) => keys.student === 1 && options.unique
    );
    assert.deepEqual(activeUniqueIndex[1].partialFilterExpression, { status: "active" });

    const placement = new Placement({
        student: studentId,
        company: companyId,
        supervisor: "Supervisor",
        contact: "supervisor@example.test",
        startDate: "2026-12-10",
        endDate: "2026-12-09",
        status: "transferred",
        assignedBy: userId
    });
    const error = await placement.validate().then(() => null, (validationError) => validationError);
    assert.ok(error);
    assert.ok(error.errors.endDate);
});

test("active placement without transfer acknowledgement returns current placement and writes nothing", async () => {
    const { controllers, calls } = createPlacementHarness({
        _id: placementId,
        startDate: "2026-11-01",
        company: { name: "Current Company" }
    });
    const response = makeResponse();

    await controllers.createPlacement(
        { user: { id: userId }, body: placementInput },
        response
    );

    assert.equal(response.statusCode, 409);
    assert.equal(response.body.code, "TRANSFER_CONFIRMATION_REQUIRED");
    assert.deepEqual(response.body.currentPlacement, {
        _id: placementId,
        status: "active",
        startDate: "2026-11-01",
        company: { name: "Current Company" }
    });
    assert.equal(calls.updates.length, 0);
    assert.equal(calls.creates.length, 0);
});

test("correct transfer acknowledgement closes history and creates replacement atomically", async () => {
    const { controllers, calls } = createPlacementHarness({
        _id: placementId,
        startDate: "2026-11-01",
        company: { name: "Current Company" }
    });
    const response = makeResponse();

    await controllers.createPlacement(
        {
            user: { id: userId },
            body: {
                ...placementInput,
                confirmTransfer: true,
                expectedActivePlacementId: placementId
            }
        },
        response
    );

    const updateCall = calls.updates[0];
    const createCall = calls.creates[0];
    assert.equal(response.statusCode, 201);
    assert.deepEqual(updateCall.filter, { _id: placementId, status: "active" });
    assert.deepEqual(updateCall.update.$set, {
        status: "transferred",
        endDate: placementInput.startDate
    });
    assert.equal(createCall.records[0].student, studentId);
    assert.equal(createCall.records[0].company, companyId);
    assert.equal(createCall.records[0].status, "active");
    assert.equal(createCall.records[0].assignedBy, userId);
    assert.equal(createCall.records[0].supervisor, "Company Supervisor");
    assert.equal(updateCall.options.session, createCall.options.session);
});

test("stale expected placement ID returns conflict without transfer writes", async () => {
    const { controllers, calls } = createPlacementHarness({
        _id: placementId,
        startDate: "2026-11-01",
        company: { name: "Current Company" }
    });
    const response = makeResponse();

    await controllers.createPlacement(
        {
            user: { id: userId },
            body: {
                ...placementInput,
                confirmTransfer: true,
                expectedActivePlacementId: "f".repeat(24)
            }
        },
        response
    );

    assert.equal(response.statusCode, 409);
    assert.equal(response.body.code, "PLACEMENT_CHANGED");
    assert.equal(response.body.currentPlacement._id, placementId);
    assert.equal(calls.updates.length, 0);
    assert.equal(calls.creates.length, 0);
});

test("expected placement ID with no active placement returns conflict without creating", async () => {
    const { controllers, calls } = createPlacementHarness(null);
    const response = makeResponse();

    await controllers.createPlacement(
        {
            user: { id: userId },
            body: {
                ...placementInput,
                confirmTransfer: true,
                expectedActivePlacementId: placementId
            }
        },
        response
    );

    assert.equal(response.statusCode, 409);
    assert.equal(response.body.code, "PLACEMENT_CHANGED");
    assert.equal(response.body.currentPlacement, null);
    assert.equal(calls.updates.length, 0);
    assert.equal(calls.creates.length, 0);
});

test("first-time placement creation succeeds without transfer acknowledgement", async () => {
    const { controllers, calls } = createPlacementHarness(null);
    const response = makeResponse();

    await controllers.createPlacement(
        { user: { id: userId }, body: placementInput },
        response
    );

    assert.equal(response.statusCode, 201);
    assert.equal(calls.updates.length, 0);
    assert.equal(calls.creates.length, 1);
    assert.equal(calls.creates[0].records[0].student, studentId);
});

test("placement ending that no longer matches active status aborts the transfer", async () => {
    const { controllers, calls } = createPlacementHarness(
        { _id: placementId, startDate: "2026-11-01", company: { name: "Current Company" } },
        { matchedCount: 0 }
    );
    const response = makeResponse();

    await controllers.createPlacement(
        {
            user: { id: userId },
            body: {
                ...placementInput,
                confirmTransfer: true,
                expectedActivePlacementId: placementId
            }
        },
        response
    );

    assert.equal(response.statusCode, 409);
    assert.equal(response.body.code, "PLACEMENT_CHANGED");
    assert.equal(calls.updates.length, 1);
    assert.equal(calls.creates.length, 0);
});

test("active placement update succeeds through a conditional atomic update", async () => {
    const activePlacement = { _id: placementId, startDate: "2026-11-01" };
    const updatedPlacement = {
        ...activePlacement,
        supervisor: "New Supervisor"
    };
    let updateCall;
    const controllers = createPlacementControllers({
        PlacementModel: {
            async findOne() {
                return activePlacement;
            },
            async findOneAndUpdate(filter, update, options) {
                updateCall = { filter, update, options };
                return updatedPlacement;
            }
        }
    });
    const response = makeResponse();

    await controllers.updatePlacement(
        {
            params: { id: placementId },
            body: { supervisor: "New Supervisor" }
        },
        response
    );

    assert.equal(response.statusCode, 200);
    assert.deepEqual(updateCall.filter, { _id: placementId, status: "active" });
    assert.deepEqual(updateCall.update.$set, { supervisor: "New Supervisor" });
    assert.equal(updateCall.options.new, true);
    assert.equal(updateCall.options.runValidators, true);
    assert.equal(response.body, updatedPlacement);
});

test("updating a placement that has already ended returns conflict", async () => {
    const controllers = createPlacementControllers({
        PlacementModel: {
            async findOne() {
                return null;
            },
            async exists() {
                return { _id: placementId };
            }
        }
    });
    const response = makeResponse();

    await controllers.updatePlacement(
        { params: { id: placementId }, body: { supervisor: "New Supervisor" } },
        response
    );

    assert.equal(response.statusCode, 409);
    assert.equal(response.body.message, "Placement is no longer active.");
});

test("concurrent transfer prevents stale placement update and returns conflict", async () => {
    const activePlacement = { _id: placementId, startDate: "2026-11-01" };
    let transferOccurred = false;
    let saveCalled = false;
    const controllers = createPlacementControllers({
        PlacementModel: {
            async findOne() {
                return {
                    ...activePlacement,
                    async save() {
                        saveCalled = true;
                    }
                };
            },
            async findOneAndUpdate(filter) {
                assert.deepEqual(filter, { _id: placementId, status: "active" });
                transferOccurred = true;
                return null;
            },
            async exists() {
                return { _id: placementId };
            }
        }
    });
    const response = makeResponse();

    await controllers.updatePlacement(
        { params: { id: placementId }, body: { supervisor: "Stale edit" } },
        response
    );

    assert.equal(transferOccurred, true);
    assert.equal(saveCalled, false);
    assert.equal(response.statusCode, 409);
    assert.equal(response.body.message, "Placement is no longer active.");
});

test("conditional update with no active match returns conflict", async () => {
    const controllers = createPlacementControllers({
        PlacementModel: {
            async findOne() {
                return { _id: placementId, startDate: "2026-11-01" };
            },
            async findOneAndUpdate() {
                return null;
            },
            async exists() {
                return { _id: placementId };
            }
        }
    });
    const response = makeResponse();

    await controllers.updatePlacement(
        { params: { id: placementId }, body: { supervisor: "Concurrent edit" } },
        response
    );

    assert.equal(response.statusCode, 409);
    assert.equal(response.body.message, "Placement is no longer active.");
});

test("student placement lookup derives ownership from the authenticated user", async () => {
    let studentFilter;
    let placementFilter;
    const placement = { _id: placementId, status: "active" };
    const controllers = createPlacementControllers({
        StudentModel: {
            findOne(filter) {
                studentFilter = filter;
                return queryFor({ _id: studentId });
            }
        },
        PlacementModel: {
            findOne(filter) {
                placementFilter = filter;
                return queryFor(placement);
            }
        }
    });
    const response = makeResponse();

    await controllers.getMyPlacement({ user: { id: userId }, params: { id: "ignored" } }, response);

    assert.deepEqual(studentFilter, {
        user: userId,
        isActive: { $ne: false }
    });
    assert.deepEqual(placementFilter, { student: studentId, status: "active" });
    assert.equal(response.body, placement);
});

test("company and placement routes require authentication and correct role guards", async () => {
    const roleGuardFor = (router, path, method) => {
        const route = router.stack
            .map((layer) => layer.route)
            .find((candidate) => candidate && candidate.path === path && candidate.methods[method]);
        assert.ok(route, `${method.toUpperCase()} ${path} should be registered`);
        assert.equal(route.stack[0].handle, protect);
        return route.stack[1].handle;
    };
    const runGuard = async (guard, role) => {
        const response = makeResponse();
        let nextCalled = false;
        await guard(
            { user: { id: userId, role } },
            response,
            () => { nextCalled = true; }
        );
        return { response, nextCalled };
    };

    const companyGuard = roleGuardFor(companyRouter, "/", "get");
    const placementTeacherGuard = roleGuardFor(placementRouter, "/", "post");
    const placementStudentGuard = roleGuardFor(placementRouter, "/me", "get");

    assert.equal((await runGuard(companyGuard, "teacher")).nextCalled, true);
    assert.equal((await runGuard(companyGuard, "student")).response.statusCode, 403);
    assert.equal((await runGuard(placementTeacherGuard, "student")).response.statusCode, 403);
    assert.equal((await runGuard(placementStudentGuard, "student")).nextCalled, true);
    assert.equal((await runGuard(placementStudentGuard, "teacher")).response.statusCode, 403);
});
