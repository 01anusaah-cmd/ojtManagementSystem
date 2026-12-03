const express = require("express");
const protect = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");
const {
    getMySubmissions,
    getSubmissions,
    reviewSubmission,
    getSubmissionFile
} = require("../controllers/submissionControllers");

const router = express.Router();

router.get("/me", protect, authorizeRoles("student"), getMySubmissions);
router.get("/", protect, authorizeRoles("teacher"), getSubmissions);
router.patch("/:id/review", protect, authorizeRoles("teacher"), reviewSubmission);
router.get("/:id/file", protect, authorizeRoles("student", "teacher"), getSubmissionFile);

module.exports = router;
