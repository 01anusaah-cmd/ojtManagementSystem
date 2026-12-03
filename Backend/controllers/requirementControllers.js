const mongoose = require("mongoose");
const Requirement = require("../models/Requirement");

const createFields = new Set(["title", "description", "deadline", "isRequired"]);
const updateFields = new Set([...createFields, "isActive"]);
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

const isCalendarDate = (value) => {
    if (typeof value !== "string" || !datePattern.test(value)) {
        return false;
    }

    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const validateRequirementInput = (body, { partial = false } = {}) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { error: "Requirement data must be an object." };
    }

    const fields = Object.keys(body);
    const allowedFields = partial ? updateFields : createFields;
    if (
        !fields.length ||
        fields.some((field) => !allowedFields.has(field)) ||
        (!partial && !Object.prototype.hasOwnProperty.call(body, "title"))
    ) {
        return {
            error: partial
                ? "Provide only title, description, deadline, isRequired, or isActive."
                : "Provide a title and optional description, deadline, and isRequired."
        };
    }

    const value = {};
    for (const field of ["title", "description"]) {
        if (body[field] === undefined) {
            continue;
        }
        if (body[field] === null && field === "description" && partial) {
            value.unset = { ...(value.unset || {}), description: 1 };
            continue;
        }
        if (typeof body[field] !== "string") {
            return { error: `${field} must be text.` };
        }
        const text = body[field].trim();
        const maxLength = field === "title" ? 150 : 2000;
        if (
            (field === "title" && !text) ||
            text.length > maxLength
        ) {
            return {
                error: field === "title"
                    ? "title must be non-empty text of at most 150 characters."
                    : "description must be at most 2000 characters."
            };
        }
        value[field] = text;
    }

    if (body.deadline !== undefined) {
        if (body.deadline === null && partial) {
            value.unset = { ...(value.unset || {}), deadline: 1 };
        } else if (body.deadline !== null) {
            if (!isCalendarDate(body.deadline)) {
                return { error: "deadline must be a valid YYYY-MM-DD date." };
            }
            value.deadline = new Date(`${body.deadline}T00:00:00.000Z`);
        }
    }

    for (const field of ["isRequired", "isActive"]) {
        if (body[field] !== undefined) {
            if (field === "isActive" && !partial) {
                return { error: "isActive may only be changed when updating a requirement." };
            }
            if (typeof body[field] !== "boolean") {
                return { error: `${field} must be a boolean.` };
            }
            value[field] = body[field];
        }
    }

    return { value };
};

const respondWithError = (res, error, message) => {
    if (error && error.code === 11000) {
        return res.status(409).json({ message: "A conflicting requirement record exists." });
    }
    if (error && (error.name === "ValidationError" || error.name === "CastError")) {
        return res.status(400).json({ message: error.message });
    }
    return res.status(500).json({ message });
};

const createRequirementControllers = ({ RequirementModel = Requirement } = {}) => {
    const getRequirements = async (req, res) => {
        const filter = req.user.role === "student" ? { isActive: true } : {};

        try {
            const requirements = await RequirementModel.find(filter)
                .sort({ deadline: 1, title: 1 })
                .lean();
            return res.status(200).json(requirements);
        } catch (error) {
            return respondWithError(res, error, "Failed to get requirements.");
        }
    };

    const createRequirement = async (req, res) => {
        const validation = validateRequirementInput(req.body);
        if (validation.error) {
            return res.status(400).json({ message: validation.error });
        }

        try {
            const requirement = await RequirementModel.create({
                ...validation.value,
                createdBy: req.user.id
            });
            return res.status(201).json(requirement);
        } catch (error) {
            return respondWithError(res, error, "Failed to create requirement.");
        }
    };

    const updateRequirement = async (req, res) => {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: "Invalid requirement ID." });
        }

        const validation = validateRequirementInput(req.body, { partial: true });
        if (validation.error) {
            return res.status(400).json({ message: validation.error });
        }

        const update = {
            $set: {
                ...validation.value,
                updatedBy: req.user.id
            }
        };
        if (update.$set.unset) {
            update.$unset = update.$set.unset;
            delete update.$set.unset;
        }

        try {
            const requirement = await RequirementModel.findByIdAndUpdate(
                req.params.id,
                update,
                { new: true, runValidators: true }
            ).lean();
            if (!requirement) {
                return res.status(404).json({ message: "Requirement not found." });
            }
            return res.status(200).json(requirement);
        } catch (error) {
            return respondWithError(res, error, "Failed to update requirement.");
        }
    };

    return { getRequirements, createRequirement, updateRequirement };
};

module.exports = {
    ...createRequirementControllers(),
    createRequirementControllers,
    validateRequirementInput
};
