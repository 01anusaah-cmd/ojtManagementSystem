const mongoose = require("mongoose");
const Attendance = require("../models/Attendance");
const Student = require("../models/Student");

const attendanceFields = new Set(["date", "timeIn", "timeOut", "task"]);
const reviewFields = new Set(["status", "remarks"]);
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

const validateAttendanceInput = (body) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { error: "Attendance data must be an object." };
    }

    const fields = Object.keys(body);
    if (
        fields.length !== attendanceFields.size ||
        fields.some((field) => !attendanceFields.has(field))
    ) {
        return {
            error: "Provide only date, timeIn, timeOut, and task."
        };
    }

    const { date, timeIn, timeOut, task } = body;
    const parsedDate = typeof date === "string" && datePattern.test(date)
        ? new Date(`${date}T00:00:00.000Z`)
        : null;
    if (
        !parsedDate ||
        Number.isNaN(parsedDate.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== date
    ) {
        return { error: "Date must be a valid YYYY-MM-DD date." };
    }

    if (
        typeof timeIn !== "string" ||
        !timePattern.test(timeIn) ||
        typeof timeOut !== "string" ||
        !timePattern.test(timeOut) ||
        timeIn === timeOut
    ) {
        return { error: "Provide valid, different 24-hour time values." };
    }

    if (typeof task !== "string" || !task.trim() || task.trim().length > 2000) {
        return { error: "Task is required and must be at most 2000 characters." };
    }

    return {
        value: {
            date,
            timeIn,
            timeOut,
            task: task.trim()
        }
    };
};

const validateReviewInput = (body) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { error: "Review data must be an object." };
    }

    const fields = Object.keys(body);
    if (
        !fields.includes("status") ||
        fields.some((field) => !reviewFields.has(field)) ||
        !["approved", "rejected"].includes(body.status)
    ) {
        return { error: "Status must be approved or rejected." };
    }

    if (
        body.remarks !== undefined &&
        (typeof body.remarks !== "string" || body.remarks.trim().length > 500)
    ) {
        return { error: "Remarks must be text of at most 500 characters." };
    }

    return {
        value: {
            status: body.status,
            ...(body.remarks === undefined ? {} : { remarks: body.remarks.trim() })
        }
    };
};

const respondWithError = (res, error, message) => {
    if (error.name === "ValidationError" || error.name === "CastError") {
        return res.status(400).json({ message: error.message });
    }

    return res.status(500).json({ message });
};

const createAttendanceControllers = ({
    AttendanceModel = Attendance,
    StudentModel = Student
} = {}) => {
    const getMyAttendance = async (req, res) => {
        try {
            const student = await StudentModel.findOne({
                user: req.user.id,
                isActive: { $ne: false }
            }).select("_id");

            if (!student) {
                return res.status(404).json({
                    message: "Your student profile was not found."
                });
            }

            const records = await AttendanceModel.find({ student: student._id })
                .sort({ date: -1, createdAt: -1 })
                .lean();

            return res.status(200).json(records);
        } catch (error) {
            return respondWithError(res, error, "Failed to get your attendance records.");
        }
    };

    const submitAttendance = async (req, res) => {
        const validation = validateAttendanceInput(req.body);
        if (validation.error) {
            return res.status(400).json({ message: validation.error });
        }

        try {
            const student = await StudentModel.findOne({
                user: req.user.id,
                isActive: { $ne: false }
            }).select("_id");

            if (!student) {
                return res.status(404).json({
                    message: "Your student profile was not found."
                });
            }

            const record = await AttendanceModel.create({
                ...validation.value,
                student: student._id,
                status: "pending"
            });

            return res.status(201).json(record);
        } catch (error) {
            return respondWithError(res, error, "Failed to submit your attendance record.");
        }
    };

    const getAllAttendance = async (req, res) => {
        try {
            const records = await AttendanceModel.find({})
                .sort({ date: -1, createdAt: -1 })
                .populate({
                    path: "student",
                    select: "studentId name user",
                    populate: {
                        path: "user",
                        select: "name email"
                    }
                })
                .lean();

            return res.status(200).json(records);
        } catch (error) {
            return respondWithError(res, error, "Failed to get attendance records.");
        }
    };

    const reviewAttendance = async (req, res) => {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: "Invalid attendance record ID." });
        }

        const validation = validateReviewInput(req.body);
        if (validation.error) {
            return res.status(400).json({ message: validation.error });
        }

        try {
            const update = {
                ...validation.value,
                reviewedBy: req.user.id,
                reviewedAt: new Date()
            };
            const record = await AttendanceModel.findOneAndUpdate(
                { _id: req.params.id, status: "pending" },
                { $set: update },
                { new: true, runValidators: true }
            );

            if (!record) {
                const existing = await AttendanceModel.findById(req.params.id).select("_id");
                return existing
                    ? res.status(409).json({ message: "This attendance record was already reviewed." })
                    : res.status(404).json({ message: "Attendance record not found." });
            }

            return res.status(200).json(record);
        } catch (error) {
            return respondWithError(res, error, "Failed to review attendance record.");
        }
    };

    return {
        getMyAttendance,
        submitAttendance,
        getAllAttendance,
        reviewAttendance
    };
};

module.exports = {
    ...createAttendanceControllers(),
    createAttendanceControllers,
    validateAttendanceInput
};
