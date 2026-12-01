const express = require("express");
const protect = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");
const {
    getMyAttendance,
    submitAttendance,
    getAllAttendance,
    reviewAttendance
} = require("../controllers/attendanceControllers");

const router = express.Router();

router.get("/me", protect, authorizeRoles("student"), getMyAttendance);
router.post("/me", protect, authorizeRoles("student"), submitAttendance);
router.get("/", protect, authorizeRoles("teacher"), getAllAttendance);
router.patch("/:id/review", protect, authorizeRoles("teacher"), reviewAttendance);

module.exports = router;
