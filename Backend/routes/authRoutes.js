const express = require("express");

const {
    register,
    login
} = require("../controllers/authControllers");

const User = require("../models/User");
const Student = require("../models/Student");
const protect = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");

const router = express.Router();

// Public routes
router.post("/register", register);
router.post("/login", login);

// Protected route: get current user
router.get("/me", protect, async (req, res) => {
    try {
        const user = await User.findById(req.user.id)
            .select("-password");

        if (!user) {
            return res.status(404).json({
                message: "User not found."
            });
        }

        const student = user.role === "student"
            ? await Student.findOne({ user: user._id })
                .select("studentId program className rollNo phone")
            : null;
        const userResponse = user.toObject();

        if (student) {
            userResponse.studentProfile = {
                studentId: student.studentId,
                program: student.program,
                className: student.className,
                rollNo: student.rollNo,
                phone: student.phone
            };
        }

        res.json(userResponse);

    } catch (error) {
        res.status(500).json({
            message: "Failed to get user."
        });
    }
});

// Teacher-only test route
router.get(
    "/teacher-test",
    protect,
    authorizeRoles("teacher"),
    (req, res) => {
        res.json({
            message: "Teacher access granted!",
            user: req.user
        });
    }
);

// Student-only test route
router.get(
    "/student-test",
    protect,
    authorizeRoles("student"),
    (req, res) => {
        res.json({
            message: "Student access granted!",
            user: req.user
        });
    }
);

module.exports = router;