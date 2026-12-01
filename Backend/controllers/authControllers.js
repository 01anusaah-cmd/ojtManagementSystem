const User = require("../models/User");
const Student = require("../models/Student");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const formatUser = (user, studentProfile) => {
    const profile = studentProfile || user.studentProfile;

    return {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        studentProfile: profile
            ? {
                studentId: profile.studentId,
                program: profile.program,
                className: profile.className,
                rollNo: profile.rollNo,
                phone: profile.phone
            }
            : undefined
    };
};

// REGISTER STUDENT
const register = async (req, res) => {
    try {
        const {
            name,
            email,
            password,
            studentId,
            program,
            className,
            rollNo,
            phone
        } = req.body || {};

        if (
            typeof name !== "string" ||
            !name.trim() ||
            typeof email !== "string" ||
            !email.trim() ||
            typeof password !== "string" ||
            !password ||
            typeof studentId !== "string" ||
            !studentId.trim() ||
            typeof program !== "string" ||
            !program.trim()
        ) {
            return res.status(400).json({
                message: "Name, email, password, student ID, and program are required."
            });
        }

        if (password.length < 8) {
            return res.status(400).json({
                message: "Password must be at least 8 characters."
            });
        }

        const normalizedName = name.trim();
        const normalizedEmail = email.trim().toLowerCase();
        const normalizedStudentId = studentId.trim().toLowerCase();
        const normalizedProgram = program.trim();

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
            return res.status(400).json({
                message: "A valid email address is required."
            });
        }

        if (normalizedStudentId.length > 50 || normalizedProgram.length > 100) {
            return res.status(400).json({
                message: "Student ID must be at most 50 characters and program at most 100 characters."
            });
        }

        const normalizedClassName = className === undefined || className === null
            ? ""
            : typeof className === "string"
                ? className.trim()
                : null;
        const normalizedPhone = phone === undefined || phone === null
            ? ""
            : typeof phone === "string"
                ? phone.trim()
                : null;

        if (normalizedClassName === null || normalizedPhone === null) {
            return res.status(400).json({
                message: "Class and phone must be text when provided."
            });
        }

        if (normalizedClassName.length > 100 || normalizedPhone.length > 32) {
            return res.status(400).json({
                message: "Class must be at most 100 characters and phone at most 32 characters."
            });
        }

        let normalizedRollNo;
        if (rollNo !== undefined && rollNo !== null && rollNo !== "") {
            if (
                typeof rollNo !== "number" ||
                !Number.isInteger(rollNo) ||
                rollNo < 1
            ) {
                return res.status(400).json({
                    message: "Roll number must be a positive whole number."
                });
            }
            normalizedRollNo = rollNo;
        }

        const existingUser = await User.findOne({
            email: normalizedEmail
        });

        if (existingUser) {
            return res.status(409).json({
                message: "Email already registered."
            });
        }

        const [existingStudentProfile, existingStudentId] = await Promise.all([
            User.findOne({
                "studentProfile.studentId": normalizedStudentId
            }).select("_id"),
            Student.findOne({
                studentId: normalizedStudentId
            }).select("_id")
        ]);

        if (existingStudentProfile || existingStudentId) {
            return res.status(409).json({
                message: "Student ID already registered."
            });
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        const user = await User.create({
            name: normalizedName,
            email: normalizedEmail,
            password: hashedPassword,
            role: "student"
        });
        let student;

        try {
            student = await Student.create({
                user: user._id,
                studentId: normalizedStudentId,
                program: normalizedProgram,
                className: normalizedClassName || undefined,
                rollNo: normalizedRollNo,
                phone: normalizedPhone || undefined
            });
        } catch (profileError) {
            try {
                await User.deleteOne({ _id: user._id });
            } catch (rollbackError) {
                return res.status(500).json({
                    message: "Registration could not be completed. An administrator should verify the account before retrying."
                });
            }

            throw profileError;
        }

        res.status(201).json({
            message: "Student registered successfully!",
            user: formatUser(user, student)
        });

    } catch (error) {
        if (error.code === 11000) {
            const duplicateFields = error.keyPattern || {};

            if (
                duplicateFields["studentProfile.studentId"] ||
                duplicateFields.studentId
            ) {
                return res.status(409).json({
                    message: "Student ID already registered."
                });
            }

            if (duplicateFields.email) {
                return res.status(409).json({
                    message: "Email already registered."
                });
            }
        }

        res.status(500).json({
            message: "Registration failed."
        });
    }
};

// LOGIN
const login = async (req, res) => {
    try {
        const { email, password } = req.body || {};

        if (
            typeof email !== "string" ||
            !email.trim() ||
            typeof password !== "string" ||
            !password
        ) {
            return res.status(400).json({
                message: "Email and password are required."
            });
        }

        const user = await User.findOne({
            email: email.trim().toLowerCase()
        });

        if (!user) {
            return res.status(401).json({
                message: "Invalid email or password."
            });
        }

        // Compare entered password with hashed password
        const isMatch = await bcrypt.compare(
            password,
            user.password
        );

        if (!isMatch) {
            return res.status(401).json({
                message: "Invalid email or password."
            });
        }

        if (user.isActive === false) {
            return res.status(403).json({
                message: "This account has been disabled. Contact an administrator."
            });
        }

        let student;
        if (user.role === "student") {
            student = await Student.findOne({ user: user._id })
                .select("studentId program className rollNo phone isActive");

            if (student && student.isActive === false) {
                return res.status(403).json({
                    message: "This account has been disabled. Contact an administrator."
                });
            }
        }

        // Create JWT token
        const token = jwt.sign(
            {
                id: user._id,
                role: user.role
            },
            process.env.JWT_SECRET,
            {
                expiresIn: "1d"
            }
        );

        // Send token and user information
        res.status(200).json({
            message: "Login successful!",
            token,
            user: formatUser(user, student)
        });

    } catch (error) {
        res.status(500).json({
            message: "Login failed."
        });
    }
};

module.exports = {
    register,
    login
};