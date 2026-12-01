const assert = require("node:assert/strict");
const test = require("node:test");
const {
    createAttendanceControllers,
    validateAttendanceInput
} = require("../controllers/attendanceControllers");

const userId = "a".repeat(24);
const studentId = "b".repeat(24);
const attendanceId = "c".repeat(24);
const validEntry = {
    date: "2026-11-26",
    timeIn: "08:00",
    timeOut: "17:00",
    task: "Reviewed client files"
};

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

test("attendance input rejects invalid dates, equal times, and client-controlled fields", () => {
    assert.match(
        validateAttendanceInput({ ...validEntry, date: "2026-13-01" }).error,
        /valid YYYY-MM-DD/
    );
    assert.match(
        validateAttendanceInput({ ...validEntry, timeOut: validEntry.timeIn }).error,
        /different 24-hour/
    );
    assert.match(
        validateAttendanceInput({ ...validEntry, student: studentId }).error,
        /only date, timeIn, timeOut, and task/
    );
    assert.deepEqual(validateAttendanceInput(validEntry).value, validEntry);
});

test("student submission links to the authenticated student's profile", async () => {
    let studentFilter;
    let createdRecord;
    const controllers = createAttendanceControllers({
        StudentModel: {
            findOne(filter) {
                studentFilter = filter;
                return { select: async () => ({ _id: studentId }) };
            }
        },
        AttendanceModel: {
            async create(record) {
                createdRecord = record;
                return { _id: attendanceId, ...record };
            }
        }
    });
    const response = makeResponse();

    await controllers.submitAttendance(
        { user: { id: userId }, body: validEntry },
        response
    );

    assert.equal(response.statusCode, 201);
    assert.deepEqual(studentFilter, {
        user: userId,
        isActive: { $ne: false }
    });
    assert.equal(createdRecord.student, studentId);
    assert.equal(createdRecord.status, "pending");
    assert.deepEqual(createdRecord, {
        ...validEntry,
        student: studentId,
        status: "pending"
    });
});

test("student attendance listing filters by the linked student profile", async () => {
    let attendanceFilter;
    const records = [{ _id: attendanceId, ...validEntry }];
    const controllers = createAttendanceControllers({
        StudentModel: {
            findOne() {
                return { select: async () => ({ _id: studentId }) };
            }
        },
        AttendanceModel: {
            find(filter) {
                attendanceFilter = filter;
                return {
                    sort() {
                        return this;
                    },
                    lean: async () => records
                };
            }
        }
    });
    const response = makeResponse();

    await controllers.getMyAttendance({ user: { id: userId } }, response);

    assert.deepEqual(attendanceFilter, { student: studentId });
    assert.deepEqual(response.body, records);
});

test("teacher review updates only pending records and records reviewer identity", async () => {
    let updateFilter;
    let updateValues;
    const controllers = createAttendanceControllers({
        AttendanceModel: {
            async findOneAndUpdate(filter, update, options) {
                updateFilter = filter;
                updateValues = { update, options };
                return { _id: attendanceId, status: "approved" };
            }
        }
    });
    const response = makeResponse();

    await controllers.reviewAttendance(
        {
            params: { id: attendanceId },
            user: { id: userId },
            body: { status: "approved", remarks: "Verified" }
        },
        response
    );

    assert.deepEqual(updateFilter, { _id: attendanceId, status: "pending" });
    assert.equal(updateValues.update.$set.status, "approved");
    assert.equal(updateValues.update.$set.remarks, "Verified");
    assert.equal(updateValues.update.$set.reviewedBy, userId);
    assert.equal(updateValues.options.runValidators, true);
    assert.equal(response.statusCode, 200);
});
