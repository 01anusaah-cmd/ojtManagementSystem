const mongoose = require("mongoose");
const Student = require("../models/Student");
const User = require("../models/User");

const populateUser = (query) => query.populate("user", "name email role isActive");

const formatStudent = (student) => {
    const response = student.toObject();

    if (response.user && typeof response.user === "object" && response.user._id) {
        response.name = response.user.name;
        response.email = response.user.email;
    }

    return response;
};

const respondWithError = (res, error, message) => {
    if (error.code === 11000) {
        return res.status(409).json({
            message: "A student profile with that student ID or account already exists."
        });
    }

    if (error.name === "ValidationError" || error.name === "CastError") {
        return res.status(400).json({
            message: error.message
        });
    }

    return res.status(500).json({ message });
};

const getAllStudents = async (req, res) => {
    try {
        const students = await populateUser(Student.find()).sort({ createdAt: -1 });
        return res.status(200).json(students.map(formatStudent));
    } catch (error) {
        return respondWithError(res, error, "Failed to get students.");
    }
};

const getStudentById = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(400).json({ message: "Invalid student ID." });
    }

    try {
        const student = await populateUser(Student.findById(req.params.id));
        if (!student) {
            return res.status(404).json({ message: "Student not found." });
        }

        return res.status(200).json(formatStudent(student));
    } catch (error) {
        return respondWithError(res, error, "Failed to get student.");
    }
};

const getMyStudent = async (req, res) => {
    try {
        const student = await populateUser(
            Student.findOne({
                user: req.user.id,
                isActive: { $ne: false }
            })
        );

        if (!student) {
            return res.status(404).json({
                message: "Your student profile was not found. Contact an administrator."
            });
        }

        return res.status(200).json(formatStudent(student));
    } catch (error) {
        return respondWithError(res, error, "Failed to get your student profile.");
    }
};

const createStudent = async (req, res) => {
    const {
        userId,
        studentId,
        program,
        className,
        rollNo,
        phone
    } = req.body || {};
    const allowedFields = new Set([
        "userId",
        "studentId",
        "program",
        "className",
        "rollNo",
        "phone"
    ]);

    if (
        Object.keys(req.body || {}).some((field) => !allowedFields.has(field)) ||
        typeof userId !== "string" ||
        !mongoose.isValidObjectId(userId) ||
        typeof studentId !== "string" ||
        !studentId.trim() ||
        typeof program !== "string" ||
        !program.trim()
    ) {
        return res.status(400).json({
            message: "A valid userId, student ID, and program are required; only profile fields may be provided."
        });
    }

    if (
        studentId.trim().length > 50 ||
        program.trim().length > 100 ||
        (className !== undefined && className !== null && typeof className !== "string") ||
        (phone !== undefined && phone !== null && typeof phone !== "string") ||
        (rollNo !== undefined &&
            rollNo !== null &&
            rollNo !== "" &&
            (typeof rollNo !== "number" || !Number.isInteger(rollNo) || rollNo < 1))
    ) {
        return res.status(400).json({ message: "One or more student profile fields are invalid." });
    }

    try {
        const user = await User.findOne({
            _id: userId,
            role: "student"
        }).select("isActive");

        if (!user) {
            return res.status(404).json({ message: "Student account not found." });
        }
        if (user.isActive === false) {
            return res.status(409).json({ message: "This student account is disabled." });
        }

        const existingProfile = await Student.findOne({ user: user._id }).select("_id");
        if (existingProfile) {
            return res.status(409).json({
                message: "This account already has a student profile."
            });
        }

        const existingLegacyStudentId = await User.findOne({
            "studentProfile.studentId": studentId.trim().toLowerCase(),
            _id: { $ne: user._id }
        }).select("_id");
        if (existingLegacyStudentId) {
            return res.status(409).json({
                message: "Student ID is already registered."
            });
        }

        const student = await Student.create({
            user: user._id,
            studentId: studentId.trim().toLowerCase(),
            program: program.trim(),
            className: typeof className === "string" ? className.trim() : undefined,
            rollNo: rollNo === "" ? undefined : rollNo,
            phone: typeof phone === "string" ? phone.trim() : undefined
        });
        await student.populate("user", "name email role isActive");

        return res.status(201).json(formatStudent(student));
    } catch (error) {
        return respondWithError(res, error, "Failed to create student profile.");
    }
};

const updateMyPhone = async (req, res) => {
    const body = req.body || {};
    const fields = Object.keys(body);

    if (
        fields.length !== 1 ||
        fields[0] !== "phone" ||
        (body.phone !== null && typeof body.phone !== "string") ||
        (typeof body.phone === "string" && body.phone.length > 32)
    ) {
        return res.status(400).json({
            message: "Only the phone field may be updated."
        });
    }

    try {
        const student = await Student.findOne({
            user: req.user.id,
            isActive: { $ne: false }
        });

        if (!student) {
            return res.status(404).json({
                message: "Your student profile was not found."
            });
        }

        student.phone = typeof body.phone === "string"
            ? body.phone.trim() || undefined
            : undefined;
        await student.save();
        await student.populate("user", "name email role isActive");

        return res.status(200).json(formatStudent(student));
    } catch (error) {
        return respondWithError(res, error, "Failed to update your phone number.");
    }
};

const updateStudent = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(400).json({ message: "Invalid student ID." });
    }

    const body = req.body || {};
    const allowedFields = new Set(["studentId", "program", "className", "rollNo", "phone"]);
    const fields = Object.keys(body);

    if (!fields.length || fields.some((field) => !allowedFields.has(field))) {
        return res.status(400).json({
            message: "Provide only student profile fields to update."
        });
    }

    for (const field of ["studentId", "program", "className", "phone"]) {
        if (
            body[field] !== undefined &&
            body[field] !== null &&
            typeof body[field] !== "string"
        ) {
            return res.status(400).json({
                message: `${field} must be text.`
            });
        }
    }

    if (
        (body.studentId !== undefined &&
            (typeof body.studentId !== "string" ||
                !body.studentId.trim() ||
                body.studentId.trim().length > 50)) ||
        (body.program !== undefined &&
            (typeof body.program !== "string" ||
                !body.program.trim() ||
                body.program.trim().length > 100)) ||
        (body.className !== undefined &&
            typeof body.className === "string" &&
            body.className.trim().length > 100) ||
        (body.phone !== undefined &&
            typeof body.phone === "string" &&
            body.phone.trim().length > 32) ||
        (body.rollNo !== undefined &&
            body.rollNo !== null &&
            body.rollNo !== "" &&
            (typeof body.rollNo !== "number" ||
                !Number.isInteger(body.rollNo) ||
                body.rollNo < 1))
    ) {
        return res.status(400).json({ message: "One or more student profile fields are invalid." });
    }

    try {
        const student = await Student.findById(req.params.id);
        if (!student) {
            return res.status(404).json({ message: "Student not found." });
        }

        if (student.isActive === false) {
            return res.status(409).json({
                message: "Inactive student profiles cannot be updated."
            });
        }

        if (body.studentId !== undefined) {
            const legacyStudentIdQuery = {
                "studentProfile.studentId": body.studentId.trim().toLowerCase()
            };
            if (student.user) {
                legacyStudentIdQuery._id = { $ne: student.user };
            }

            const existingLegacyStudentId = await User.findOne(legacyStudentIdQuery)
                .select("_id");
            if (existingLegacyStudentId) {
                return res.status(409).json({
                    message: "Student ID is already registered."
                });
            }
        }

        for (const field of fields) {
            if (field === "rollNo" && (body.rollNo === null || body.rollNo === "")) {
                student.rollNo = undefined;
            } else if (body[field] === null && ["className", "phone"].includes(field)) {
                student[field] = undefined;
            } else if (typeof body[field] === "string") {
                student[field] = body[field].trim();
            } else {
                student[field] = body[field];
            }
        }

        await student.save();
        await student.populate("user", "name email role isActive");

        return res.status(200).json(formatStudent(student));
    } catch (error) {
        return respondWithError(res, error, "Failed to update student.");
    }
};

const deleteStudent = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(400).json({ message: "Invalid student ID." });
    }

    try {
        const student = await Student.findById(req.params.id);
        if (!student) {
            return res.status(404).json({ message: "Student not found." });
        }

        if (student.isActive === false) {
            await student.populate("user", "name email role isActive");
            return res.status(200).json({
                message: "Student profile is already inactive.",
                student: formatStudent(student)
            });
        }

        if (student.user) {
            const user = await User.findOneAndUpdate(
                { _id: student.user, role: "student" },
                { $set: { isActive: false } },
                { new: true }
            ).select("_id");

            if (!user) {
                return res.status(409).json({
                    message: "The linked student account could not be found; no records were changed."
                });
            }
        }

        student.isActive = false;
        student.deletedAt = new Date();
        await student.save();
        await student.populate("user", "name email role isActive");

        return res.status(200).json({
            message: "Student profile deactivated. Its records have been preserved.",
            student: formatStudent(student)
        });
    } catch (error) {
        return respondWithError(res, error, "Failed to deactivate student.");
    }
};

module.exports = {
    createStudent,
    getAllStudents,
    getStudentById,
    getMyStudent,
    updateMyPhone,
    updateStudent,
    deleteStudent
};
