const mongoose = require("mongoose");

const studentSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User"
        },

        studentId: {
            type: String,
            trim: true,
            lowercase: true,
            maxlength: 50
        },

        program: {
            type: String,
            trim: true,
            maxlength: 100
        },

        name: {
            type: String,
            trim: true
        },

        rollNo: {
            type: Number,
            min: 1,
            validate: {
                validator: Number.isInteger,
                message: "Roll number must be a whole number."
            }
        },

        className: {
            type: String,
            trim: true,
            maxlength: 100
        },

        phone: {
            type: String,
            trim: true,
            maxlength: 32
        },

        email: {
            type: String,
            trim: true,
            lowercase: true
        },

        isActive: {
            type: Boolean,
            default: true
        },

        deletedAt: {
            type: Date,
            default: null
        }
    },
    {
        timestamps: true
    }
);

studentSchema.index(
    { user: 1 },
    {
        unique: true,
        partialFilterExpression: {
            user: { $type: "objectId" }
        }
    }
);

studentSchema.index(
    { studentId: 1 },
    {
        unique: true,
        partialFilterExpression: {
            studentId: { $type: "string" }
        }
    }
);

module.exports = mongoose.model("Student", studentSchema);