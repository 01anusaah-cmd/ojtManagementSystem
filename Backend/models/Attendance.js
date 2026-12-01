const mongoose = require("mongoose");

const attendanceSchema = new mongoose.Schema(
    {
        student: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Student",
            required: true
        },

        date: {
            type: String,
            required: true,
            match: /^\d{4}-\d{2}-\d{2}$/
        },

        timeIn: {
            type: String,
            required: true,
            match: /^(?:[01]\d|2[0-3]):[0-5]\d$/
        },

        timeOut: {
            type: String,
            required: true,
            match: /^(?:[01]\d|2[0-3]):[0-5]\d$/
        },

        task: {
            type: String,
            required: true,
            trim: true,
            maxlength: 2000
        },

        status: {
            type: String,
            enum: ["pending", "approved", "rejected"],
            default: "pending",
            required: true
        },

        remarks: {
            type: String,
            trim: true,
            maxlength: 500,
            default: ""
        },

        reviewedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User"
        },

        reviewedAt: {
            type: Date
        }
    },
    {
        timestamps: true
    }
);

attendanceSchema.index({ student: 1, date: -1, createdAt: -1 });
attendanceSchema.index({ status: 1, date: -1 });

module.exports = mongoose.model("Attendance", attendanceSchema);
