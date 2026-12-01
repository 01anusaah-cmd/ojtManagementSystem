const express = require("express");
const protect = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");
const {
    createStudent,
    getAllStudents,
    getStudentById,
    getMyStudent,
    updateMyPhone,
    updateStudent,
    deleteStudent
} = require("../controllers/studentControllers");

const router = express.Router();

router.get("/me", protect, authorizeRoles("student"), getMyStudent);
router.patch("/me", protect, authorizeRoles("student"), updateMyPhone);

router.get("/", protect, authorizeRoles("teacher"), getAllStudents);
router.post("/", protect, authorizeRoles("teacher"), createStudent);
router.get("/:id", protect, authorizeRoles("teacher"), getStudentById);
router.put("/:id", protect, authorizeRoles("teacher"), updateStudent);
router.delete("/:id", protect, authorizeRoles("teacher"), deleteStudent);

module.exports = router;
