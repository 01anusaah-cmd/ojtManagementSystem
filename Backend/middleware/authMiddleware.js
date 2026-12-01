const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const User = require("../models/User");

const protect = async (req, res, next) => {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({
            message: "Not authorized. Token missing."
        });
    }

    let decoded;
    try {
        decoded = jwt.verify(authHeader.slice(7), process.env.JWT_SECRET);
    } catch (error) {
        return res.status(401).json({
            message: "Invalid or expired token."
        });
    }

    if (!decoded || !mongoose.isValidObjectId(decoded.id)) {
        return res.status(401).json({
            message: "Invalid or expired token."
        });
    }

    let user;
    try {
        user = await User.findById(decoded.id).select("role isActive");
    } catch (error) {
        return res.status(500).json({
            message: "Unable to verify the account."
        });
    }

    if (!user || user.isActive === false) {
        return res.status(401).json({
            message: "This account is unavailable. Please sign in again."
        });
    }

    req.user = {
        id: user._id.toString(),
        role: user.role
    };

    return next();
};

module.exports = protect;