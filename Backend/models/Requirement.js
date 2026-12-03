const mongoose = require("mongoose");

const requirementSchema = new mongoose.Schema(
    {
        title: {
            type: String,
            required: true,
            trim: true,
            maxlength: 150
        },

        description: {
            type: String,
            trim: true,
            maxlength: 2000
        },

        deadline: {
            type: Date
        },

        isRequired: {
            type: Boolean,
            default: true,
            required: true
        },

        isActive: {
            type: Boolean,
            default: true,
            required: true
        },

        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        },

        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User"
        }
    },
    {
        timestamps: true
    }
);

requirementSchema.index({ isActive: 1, deadline: 1 });

module.exports = mongoose.model("Requirement", requirementSchema);
