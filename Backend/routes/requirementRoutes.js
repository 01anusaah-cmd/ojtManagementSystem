const express = require("express");
const mongoose = require("mongoose");
const protect = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");
const {
    uploadSubmissionFile,
    handleUploadError
} = require("../middleware/submissionUploadMiddleware");
const {
    getRequirements,
    createRequirement,
    updateRequirement
} = require("../controllers/requirementControllers");
const { submitRequirement } = require("../controllers/submissionControllers");

const router = express.Router();

const validateRequirementId = (req, res, next) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(400).json({ message: "Invalid requirement ID." });
    }
    return next();
};

router.get("/", protect, authorizeRoles("student", "teacher"), getRequirements);
router.post("/", protect, authorizeRoles("teacher"), createRequirement);
router.patch("/:id", protect, authorizeRoles("teacher"), updateRequirement);
router.post(
    "/:id/submissions",
    protect,
    authorizeRoles("student"),
    validateRequirementId,
    uploadSubmissionFile,
    handleUploadError,
    submitRequirement
);

module.exports = router;
