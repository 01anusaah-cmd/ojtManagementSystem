const mongoose = require("mongoose");
const Requirement = require("../models/Requirement");
const RequirementSubmission = require("../models/RequirementSubmission");
const Student = require("../models/Student");
const { defaultFileStorage } = require("../services/submissionFileStorage");

const validStatuses = new Set(["pending", "approved", "rejected"]);
const reviewFields = new Set(["status", "feedback"]);

const safeDownloadName = (originalName) => {
    const name = typeof originalName === "string"
        ? originalName.replace(/[\\/\x00-\x1f\x7f"]/g, "_").trim()
        : "";
    return (name || "requirement-document").slice(0, 255);
};

const safeSubmission = (submission) => {
    const value = submission && typeof submission.toObject === "function"
        ? submission.toObject()
        : { ...submission };
    delete value.storageKey;
    return value;
};

const respondWithError = (res, error, message) => {
    if (error && error.code === 11000) {
        return res.status(409).json({ message: "That submission attempt already exists." });
    }
    if (error && (error.name === "ValidationError" || error.name === "CastError")) {
        return res.status(400).json({ message: error.message });
    }
    return res.status(500).json({ message });
};

const validateReviewInput = (body) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { error: "Review data must be an object." };
    }

    const fields = Object.keys(body);
    if (!fields.length || fields.some((field) => !reviewFields.has(field))) {
        return { error: "Provide only status and optional feedback." };
    }
    if (body.status !== "approved" && body.status !== "rejected") {
        return { error: "status must be approved or rejected." };
    }
    if (
        body.feedback !== undefined &&
        (typeof body.feedback !== "string" || body.feedback.trim().length > 2000)
    ) {
        return { error: "feedback must be text of at most 2000 characters." };
    }
    const feedback = typeof body.feedback === "string" ? body.feedback.trim() : "";
    if (body.status === "rejected" && !feedback) {
        return { error: "Feedback is required when rejecting a submission." };
    }

    return { value: { status: body.status, feedback } };
};

const createSubmissionControllers = ({
    SubmissionModel = RequirementSubmission,
    StudentModel = Student,
    RequirementModel = Requirement,
    FileStorage = defaultFileStorage
} = {}) => {
    const getMySubmissions = async (req, res) => {
        try {
            const student = await StudentModel.findOne({
                user: req.user.id,
                isActive: { $ne: false }
            }).select("_id");

            if (!student) {
                return res.status(404).json({ message: "Your student profile was not found." });
            }

            const submissions = await SubmissionModel.find({ student: student._id })
                .sort({ requirement: 1, attemptNumber: -1 })
                .populate("requirement", "title description deadline isRequired isActive")
                .populate("reviewedBy", "name email")
                .lean();
            return res.status(200).json(submissions.map(safeSubmission));
        } catch (error) {
            return respondWithError(res, error, "Failed to get your submissions.");
        }
    };

    const getSubmissions = async (req, res) => {
        const filter = {};
        if (req.query.status !== undefined) {
            if (typeof req.query.status !== "string" || !validStatuses.has(req.query.status)) {
                return res.status(400).json({
                    message: "status must be pending, approved, or rejected."
                });
            }
            filter.status = req.query.status;
        }

        try {
            const submissions = await SubmissionModel.find(filter)
                .sort({ submittedAt: -1, createdAt: -1 })
                .populate({
                    path: "student",
                    select: "studentId program className rollNo user",
                    populate: { path: "user", select: "name email" }
                })
                .populate("requirement", "title description deadline isRequired isActive")
                .populate("reviewedBy", "name email")
                .lean();
            return res.status(200).json(submissions.map(safeSubmission));
        } catch (error) {
            return respondWithError(res, error, "Failed to get submissions.");
        }
    };

    const submitRequirement = async (req, res) => {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: "Invalid requirement ID." });
        }
        if (!req.file) {
            return res.status(400).json({ message: "A file field named file is required." });
        }

        const file = req.file;
        const cleanupAndRespond = async (status, message, error) => {
            try {
                await FileStorage.remove(file.filename);
            } catch (cleanupError) {
                console.error("Failed to remove a rejected requirement upload.", cleanupError);
                return res.status(500).json({
                    message: "The upload could not be completed and its temporary file could not be removed."
                });
            }
            if (error) {
                return respondWithError(res, error, message);
            }
            return res.status(status).json({ message });
        };

        let metadata;
        try {
            metadata = await FileStorage.inspectUploadedFile(file);
        } catch (error) {
            return cleanupAndRespond(
                error.statusCode || 500,
                error.statusCode ? error.message : "Could not validate the uploaded file.",
                error.statusCode ? null : error
            );
        }

        try {
            const requirement = await RequirementModel.findOne({
                _id: req.params.id,
                isActive: true
            }).select("_id");
            if (!requirement) {
                const exists = await RequirementModel.exists({ _id: req.params.id });
                return cleanupAndRespond(
                    exists ? 409 : 404,
                    exists ? "This requirement is inactive." : "Requirement not found."
                );
            }

            const student = await StudentModel.findOne({
                user: req.user.id,
                isActive: { $ne: false }
            }).select("_id");
            if (!student) {
                return cleanupAndRespond(404, "Your student profile was not found.");
            }

            const blockingSubmission = await SubmissionModel.findOne({
                student: student._id,
                requirement: req.params.id,
                status: { $in: ["pending", "approved"] }
            }).select("status");
            if (blockingSubmission) {
                return cleanupAndRespond(
                    409,
                    blockingSubmission.status === "approved"
                        ? "An approved submission cannot be replaced."
                        : "A submission is already pending review."
                );
            }

            const latestAttempt = await SubmissionModel.findOne({
                student: student._id,
                requirement: req.params.id
            })
                .sort({ attemptNumber: -1 })
                .select("attemptNumber");
            const attemptNumber = latestAttempt ? latestAttempt.attemptNumber + 1 : 1;
            if (!Number.isSafeInteger(attemptNumber)) {
                return cleanupAndRespond(409, "No further submission attempts are available.");
            }

            const submission = await SubmissionModel.create({
                requirement: req.params.id,
                student: student._id,
                attemptNumber,
                status: "pending",
                feedback: "",
                ...metadata
            });
            return res.status(201).json(safeSubmission(submission));
        } catch (error) {
            const status = error && error.code === 11000
                ? 409
                : error && ["ValidationError", "CastError"].includes(error.name)
                    ? 400
                    : 500;
            const message = status === 409
                ? "A submission attempt was created concurrently. Refresh and try again."
                : status === 400
                    ? "Submission metadata failed validation."
                    : "Failed to save the submission.";
            return cleanupAndRespond(status, message);
        }
    };

    const reviewSubmission = async (req, res) => {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: "Invalid submission ID." });
        }

        const validation = validateReviewInput(req.body);
        if (validation.error) {
            return res.status(400).json({ message: validation.error });
        }

        try {
            const submission = await SubmissionModel.findOneAndUpdate(
                { _id: req.params.id, status: "pending" },
                {
                    $set: {
                        status: validation.value.status,
                        feedback: validation.value.feedback,
                        reviewedBy: req.user.id,
                        reviewedAt: new Date()
                    }
                },
                { new: true, runValidators: true }
            );

            if (!submission) {
                const exists = await SubmissionModel.exists({ _id: req.params.id });
                return exists
                    ? res.status(409).json({ message: "Submission has already been reviewed." })
                    : res.status(404).json({ message: "Submission not found." });
            }

            return res.status(200).json(safeSubmission(submission));
        } catch (error) {
            return respondWithError(res, error, "Failed to review submission.");
        }
    };

    const getSubmissionFile = async (req, res) => {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ message: "Invalid submission ID." });
        }

        try {
            const submission = await SubmissionModel.findById(req.params.id)
                .select("student storageKey originalName mimeType");
            if (!submission) {
                return res.status(404).json({ message: "Submission file not found." });
            }

            if (req.user.role === "student") {
                const student = await StudentModel.findOne({
                    user: req.user.id,
                    isActive: { $ne: false }
                }).select("_id");
                if (!student || String(student._id) !== String(submission.student)) {
                    return res.status(404).json({ message: "Submission file not found." });
                }
            } else if (req.user.role !== "teacher") {
                return res.status(403).json({ message: "You do not have permission to access this file." });
            }

            if (!await FileStorage.exists(submission.storageKey)) {
                return res.status(404).json({ message: "Submission file not found." });
            }

            const downloadName = safeDownloadName(submission.originalName);
            res.set("Cache-Control", "private, no-store");
            res.set("X-Content-Type-Options", "nosniff");
            res.set("Content-Security-Policy", "sandbox");
            res.type(submission.mimeType);
            return res.download(
                FileStorage.getFilePath(submission.storageKey),
                downloadName,
                (error) => {
                    if (!error) {
                        return;
                    }
                    if (res.headersSent) {
                        res.destroy(error);
                        return;
                    }
                    if (error.code === "ENOENT") {
                        return res.status(404).json({ message: "Submission file not found." });
                    }
                    console.error("Failed to download a requirement submission.", error);
                    return res.status(500).json({ message: "Could not download the submission file." });
                }
            );
        } catch (error) {
            return respondWithError(res, error, "Could not download the submission file.");
        }
    };

    return {
        getMySubmissions,
        getSubmissions,
        submitRequirement,
        reviewSubmission,
        getSubmissionFile
    };
};

module.exports = {
    ...createSubmissionControllers(),
    createSubmissionControllers,
    validateReviewInput
};
