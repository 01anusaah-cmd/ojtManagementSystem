const mongoose = require("mongoose");
const Company = require("../models/Company");
const Placement = require("../models/Placement");
const Student = require("../models/Student");

const createFields = new Set([
    "studentId",
    "companyId",
    "startDate",
    "supervisor",
    "contact",
    "confirmTransfer",
    "expectedActivePlacementId"
]);
const updateFields = new Set(["companyId", "supervisor", "contact", "status", "endDate"]);
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

const isValidDate = (value) => {
    if (typeof value !== "string" || !datePattern.test(value)) {
        return false;
    }
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const validatePlacementInput = (body, { partial = false } = {}) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { error: "Placement data must be an object." };
    }

    const fields = Object.keys(body);
    const allowedFields = partial ? updateFields : createFields;
    if (!fields.length || fields.some((field) => !allowedFields.has(field))) {
        return {
            error: partial
                ? "Provide only companyId, supervisor, contact, status, or endDate."
                : "Provide studentId, companyId, startDate, and optional supervisor/contact."
        };
    }

    if (
        !partial &&
        (
            typeof body.studentId !== "string" ||
            !mongoose.isValidObjectId(body.studentId) ||
            typeof body.companyId !== "string" ||
            !mongoose.isValidObjectId(body.companyId) ||
            !isValidDate(body.startDate)
        )
    ) {
        return { error: "Valid studentId, companyId, and YYYY-MM-DD startDate are required." };
    }

    if (
        !partial &&
        body.confirmTransfer !== undefined &&
        typeof body.confirmTransfer !== "boolean"
    ) {
        return { error: "confirmTransfer must be a boolean." };
    }

    if (
        !partial &&
        body.expectedActivePlacementId !== undefined &&
        (
            typeof body.expectedActivePlacementId !== "string" ||
            !mongoose.isValidObjectId(body.expectedActivePlacementId)
        )
    ) {
        return { error: "expectedActivePlacementId must be a valid placement ID." };
    }

    if (
        partial &&
        body.companyId !== undefined &&
        (typeof body.companyId !== "string" || !mongoose.isValidObjectId(body.companyId))
    ) {
        return { error: "companyId must be a valid ID." };
    }

    for (const field of ["supervisor", "contact"]) {
        if (
            body[field] !== undefined &&
            (typeof body[field] !== "string" || !body[field].trim() || body[field].trim().length > 150)
        ) {
            return { error: `${field} must be non-empty text of at most 150 characters.` };
        }
    }

    if (
        partial &&
        body.status !== undefined &&
        body.status !== "completed"
    ) {
        return { error: "An active placement may only be ended as completed; use a new placement to transfer." };
    }

    if (partial && body.status === "completed" && !isValidDate(body.endDate)) {
        return { error: "A valid YYYY-MM-DD endDate is required to complete a placement." };
    }
    if (partial && body.endDate !== undefined && body.status !== "completed") {
        return { error: "endDate may only be set when completing an active placement." };
    }
    if (partial && body.endDate !== undefined && !isValidDate(body.endDate)) {
        return { error: "endDate must be a valid YYYY-MM-DD date." };
    }

    return { value: body };
};

const isTransactionUnavailable = (error) => (
    (error && [20, 303].includes(error.code)) ||
    /Transaction numbers are only allowed|transactions? (?:are )?not supported|replica set member or mongos/i
        .test(`${error && error.message || ""} ${error && error.codeName || ""}`)
);

const respondWithError = (res, error, message) => {
    if (error.code === 11000) {
        return res.status(409).json({ message: "The student already has an active placement." });
    }
    if (error.name === "ValidationError" || error.name === "CastError") {
        return res.status(400).json({ message: error.message });
    }
    if (isTransactionUnavailable(error)) {
        return res.status(503).json({
            message: "MongoDB transactions are unavailable; no placement change was applied."
        });
    }
    return res.status(500).json({ message });
};

const withTransaction = async (connection, operation) => {
    const session = await connection.startSession();
    try {
        return await session.withTransaction(() => operation(session));
    } finally {
        await session.endSession();
    }
};

const createPlacementError = (statusCode, code, message, currentPlacement) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    if (currentPlacement !== undefined) {
        error.currentPlacement = currentPlacement;
    }
    return error;
};

const describeCurrentPlacement = (placement) => ({
    _id: String(placement._id),
    status: "active",
    startDate: placement.startDate,
    company: placement.company && typeof placement.company === "object"
        ? { name: placement.company.name || "Unknown company" }
        : null
});

const createPlacementControllers = ({
    PlacementModel = Placement,
    StudentModel = Student,
    CompanyModel = Company,
    connection = mongoose.connection
} = {}) => {
    const getPlacements = async (req, res) => {
        try {
            const placements = await PlacementModel.find({})
                .sort({ startDate: -1, createdAt: -1 })
                .populate("student")
                .populate("company")
                .populate("assignedBy", "name email")
                .lean();
            return res.status(200).json(placements);
        } catch (error) {
            return respondWithError(res, error, "Failed to get placements.");
        }
    };

    const createPlacement = async (req, res) => {
        const validation = validatePlacementInput(req.body);
        if (validation.error) {
            return res.status(400).json({ message: validation.error });
        }

        try {
            const placement = await withTransaction(connection, async (session) => {
                const student = await StudentModel.findOne({
                    _id: validation.value.studentId,
                    isActive: { $ne: false }
                }).session(session).select("_id");
                if (!student) {
                    throw createPlacementError(404, undefined, "Student profile not found or inactive.");
                }

                const company = await CompanyModel.findOne({
                    _id: validation.value.companyId,
                    isActive: true
                }).session(session).select("supervisor contact");
                if (!company) {
                    throw createPlacementError(404, undefined, "Active company not found.");
                }

                const current = await PlacementModel.findOne({
                    student: student._id,
                    status: "active"
                }).session(session).populate("company", "name").select("_id startDate company");

                if (current) {
                    const currentPlacement = describeCurrentPlacement(current);
                    if (
                        validation.value.confirmTransfer !== true ||
                        validation.value.expectedActivePlacementId === undefined
                    ) {
                        throw createPlacementError(
                            409,
                            "TRANSFER_CONFIRMATION_REQUIRED",
                            "The student already has an active placement. Confirm the transfer using its current placement ID.",
                            currentPlacement
                        );
                    }

                    if (
                        validation.value.expectedActivePlacementId.toLowerCase() !==
                        currentPlacement._id.toLowerCase()
                    ) {
                        throw createPlacementError(
                            409,
                            "PLACEMENT_CHANGED",
                            "The active placement changed. Review the current placement before trying again.",
                            currentPlacement
                        );
                    }
                } else if (
                    validation.value.expectedActivePlacementId !== undefined ||
                    validation.value.confirmTransfer === true
                ) {
                    throw createPlacementError(
                        409,
                        "PLACEMENT_CHANGED",
                        "The expected active placement no longer exists. Review the latest placement history before trying again.",
                        null
                    );
                }

                if (current && validation.value.startDate < current.startDate) {
                    throw createPlacementError(400, undefined, "A transfer cannot start before the current placement.");
                }

                if (current) {
                    const ended = await PlacementModel.updateOne(
                        { _id: current._id, status: "active" },
                        {
                            $set: {
                                status: "transferred",
                                endDate: validation.value.startDate
                            }
                        },
                        { session, runValidators: true }
                    );
                    if (ended.matchedCount !== 1) {
                        throw createPlacementError(
                            409,
                            "PLACEMENT_CHANGED",
                            "The active placement changed before the transfer could be applied. Review the latest placement history."
                        );
                    }
                }

                const [created] = await PlacementModel.create([{
                    student: student._id,
                    company: company._id,
                    supervisor: validation.value.supervisor || company.supervisor,
                    contact: validation.value.contact || company.contact,
                    startDate: validation.value.startDate,
                    status: "active",
                    assignedBy: req.user.id
                }], { session });
                return created;
            });

            return res.status(201).json(placement);
        } catch (error) {
            if (error.statusCode) {
                return res.status(error.statusCode).json({
                    message: error.message,
                    ...(error.code ? { code: error.code } : {}),
                    ...(error.currentPlacement !== undefined
                        ? { currentPlacement: error.currentPlacement }
                        : {})
                });
            }
            if (error.code === 11000) {
                return res.status(409).json({
                    code: "PLACEMENT_CHANGED",
                    message: "An active placement was created concurrently. Review the latest placement history before trying again."
                });
            }
            return respondWithError(res, error, "Failed to create placement.");
        }
    };

    const updatePlacement = async (req, res) => {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: "Invalid placement ID." });
        }
        const validation = validatePlacementInput(req.body, { partial: true });
        if (validation.error) {
            return res.status(400).json({ message: validation.error });
        }

        try {
            const placement = await PlacementModel.findOne({
                _id: req.params.id,
                status: "active"
            });
            if (!placement) {
                const exists = await PlacementModel.exists({ _id: req.params.id });
                return exists
                    ? res.status(409).json({ message: "Placement is no longer active." })
                    : res.status(404).json({ message: "Placement not found." });
            }

            const updates = {};
            if (validation.value.companyId) {
                const company = await CompanyModel.findOne({
                    _id: validation.value.companyId,
                    isActive: true
                }).select("_id");
                if (!company) {
                    return res.status(404).json({ message: "Active company not found." });
                }
                updates.company = company._id;
            }

            for (const field of ["supervisor", "contact"]) {
                if (validation.value[field] !== undefined) {
                    updates[field] = validation.value[field].trim();
                }
            }

            if (validation.value.status === "completed") {
                if (validation.value.endDate < placement.startDate) {
                    return res.status(400).json({
                        message: "endDate cannot be before startDate."
                    });
                }
                updates.status = "completed";
                updates.endDate = validation.value.endDate;
            }

            const updatedPlacement = await PlacementModel.findOneAndUpdate(
                { _id: req.params.id, status: "active" },
                { $set: updates },
                { new: true, runValidators: true }
            );
            if (!updatedPlacement) {
                const exists = await PlacementModel.exists({ _id: req.params.id });
                return exists
                    ? res.status(409).json({ message: "Placement is no longer active." })
                    : res.status(404).json({ message: "Placement not found." });
            }
            return res.status(200).json(updatedPlacement);
        } catch (error) {
            return respondWithError(res, error, "Failed to update placement.");
        }
    };

    const getMyPlacement = async (req, res) => {
        try {
            const student = await StudentModel.findOne({
                user: req.user.id,
                isActive: { $ne: false }
            }).select("_id");
            if (!student) {
                return res.status(404).json({ message: "Your student profile was not found." });
            }

            const placement = await PlacementModel.findOne({
                student: student._id,
                status: "active"
            }).populate("company").lean();
            return res.status(200).json(placement);
        } catch (error) {
            return respondWithError(res, error, "Failed to get your placement.");
        }
    };

    return {
        getPlacements,
        createPlacement,
        updatePlacement,
        getMyPlacement
    };
};

module.exports = {
    ...createPlacementControllers(),
    createPlacementControllers,
    validatePlacementInput
};
