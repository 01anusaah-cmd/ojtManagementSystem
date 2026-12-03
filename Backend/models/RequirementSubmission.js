const mongoose = require("mongoose");

const submissionSchema = new mongoose.Schema(
    {
        requirement: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Requirement",
            required: true,
            immutable: true
        },

        student: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Student",
            required: true,
            immutable: true
        },

        attemptNumber: {
            type: Number,
            required: true,
            min: 1,
            validate: {
                validator: Number.isSafeInteger,
                message: "Attempt number must be a positive whole number."
            },
            immutable: true
        },

        status: {
            type: String,
            enum: ["pending", "approved", "rejected"],
            default: "pending",
            required: true
        },

        feedback: {
            type: String,
            trim: true,
            maxlength: 2000,
            default: ""
        },

        storageKey: {
            type: String,
            required: true,
            trim: true,
            maxlength: 512,
            immutable: true
        },

        originalName: {
            type: String,
            required: true,
            trim: true,
            maxlength: 255,
            immutable: true
        },

        mimeType: {
            type: String,
            required: true,
            trim: true,
            maxlength: 127,
            match: [
                /^[\w!#$&^_.+-]+\/[\w!#$&^_.+-]+$/,
                "MIME type must be a valid type/subtype value."
            ],
            immutable: true
        },

        size: {
            type: Number,
            required: true,
            min: 1,
            validate: {
                validator: Number.isSafeInteger,
                message: "File size must be a positive whole number of bytes."
            },
            immutable: true
        },

        checksum: {
            type: String,
            required: true,
            trim: true,
            lowercase: true,
            match: [/^[a-f0-9]{64}$/, "Checksum must be a SHA-256 hex digest."],
            immutable: true
        },

        submittedAt: {
            type: Date,
            required: true,
            default: Date.now,
            immutable: true
        },

        reviewedAt: {
            type: Date
        },

        reviewedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User"
        }
    },
    {
        timestamps: true
    }
);

submissionSchema.index(
    { student: 1, requirement: 1, attemptNumber: 1 },
    { unique: true }
);
submissionSchema.index({ status: 1, submittedAt: -1 });

module.exports = mongoose.model("RequirementSubmission", submissionSchema);
