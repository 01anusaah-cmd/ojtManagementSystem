const mongoose = require("mongoose");
const Company = require("../models/Company");

const companyFields = new Set(["name", "address", "supervisor", "contact"]);

const validateCompanyInput = (body, { partial = false } = {}) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { error: "Company data must be an object." };
    }

    const fields = Object.keys(body);
    if (
        !fields.length ||
        fields.some((field) => !companyFields.has(field)) ||
        (!partial && fields.length !== companyFields.size)
    ) {
        return {
            error: partial
                ? "Provide only name, address, supervisor, or contact."
                : "Provide name, address, supervisor, and contact."
        };
    }

    const value = {};
    for (const field of fields) {
        if (typeof body[field] !== "string" || !body[field].trim()) {
            return { error: `${field} must be non-empty text.` };
        }

        const maxLength = field === "address" ? 500 : 150;
        if (body[field].trim().length > maxLength) {
            return { error: `${field} must be at most ${maxLength} characters.` };
        }
        value[field] = body[field].trim();
    }

    return { value };
};

const respondWithError = (res, error, message) => {
    if (error.code === 11000) {
        return res.status(409).json({ message: "A conflicting company record exists." });
    }
    if (error.name === "ValidationError" || error.name === "CastError") {
        return res.status(400).json({ message: error.message });
    }
    return res.status(500).json({ message });
};

const createCompanyControllers = ({ CompanyModel = Company } = {}) => {
    const getCompanies = async (req, res) => {
        try {
            const companies = await CompanyModel.find({})
                .sort({ isActive: -1, name: 1 })
                .lean();
            return res.status(200).json(companies);
        } catch (error) {
            return respondWithError(res, error, "Failed to get companies.");
        }
    };

    const createCompany = async (req, res) => {
        const validation = validateCompanyInput(req.body);
        if (validation.error) {
            return res.status(400).json({ message: validation.error });
        }

        try {
            const company = await CompanyModel.create({
                ...validation.value,
                createdBy: req.user.id
            });
            return res.status(201).json(company);
        } catch (error) {
            return respondWithError(res, error, "Failed to create company.");
        }
    };

    const getCompanyById = async (req, res) => {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: "Invalid company ID." });
        }

        try {
            const company = await CompanyModel.findById(req.params.id).lean();
            if (!company) {
                return res.status(404).json({ message: "Company not found." });
            }
            return res.status(200).json(company);
        } catch (error) {
            return respondWithError(res, error, "Failed to get company.");
        }
    };

    const updateCompany = async (req, res) => {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: "Invalid company ID." });
        }

        const validation = validateCompanyInput(req.body, { partial: true });
        if (validation.error) {
            return res.status(400).json({ message: validation.error });
        }

        try {
            const company = await CompanyModel.findOneAndUpdate(
                { _id: req.params.id, isActive: true },
                { $set: validation.value },
                { new: true, runValidators: true }
            );
            if (!company) {
                const exists = await CompanyModel.exists({ _id: req.params.id });
                return exists
                    ? res.status(409).json({ message: "Company is deactivated." })
                    : res.status(404).json({ message: "Company not found." });
            }
            return res.status(200).json(company);
        } catch (error) {
            return respondWithError(res, error, "Failed to update company.");
        }
    };

    const deactivateCompany = async (req, res) => {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: "Invalid company ID." });
        }

        try {
            const company = await CompanyModel.findOneAndUpdate(
                { _id: req.params.id, isActive: true },
                { $set: { isActive: false, deactivatedAt: new Date() } },
                { new: true, runValidators: true }
            );
            if (!company) {
                const exists = await CompanyModel.exists({ _id: req.params.id });
                return exists
                    ? res.status(200).json({ message: "Company is already deactivated." })
                    : res.status(404).json({ message: "Company not found." });
            }
            return res.status(200).json(company);
        } catch (error) {
            return respondWithError(res, error, "Failed to deactivate company.");
        }
    };

    return {
        getCompanies,
        createCompany,
        getCompanyById,
        updateCompany,
        deactivateCompany
    };
};

module.exports = {
    ...createCompanyControllers(),
    createCompanyControllers,
    validateCompanyInput
};
