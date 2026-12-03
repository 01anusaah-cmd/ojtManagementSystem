const mongoose = require("mongoose");

const companySchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
            maxlength: 150
        },

        address: {
            type: String,
            required: true,
            trim: true,
            maxlength: 500
        },

        supervisor: {
            type: String,
            required: true,
            trim: true,
            maxlength: 150
        },

        contact: {
            type: String,
            required: true,
            trim: true,
            maxlength: 150
        },

        isActive: {
            type: Boolean,
            default: true,
            required: true
        },

        deactivatedAt: {
            type: Date,
            default: null
        },

        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        }
    },
    {
        timestamps: true
    }
);

companySchema.index({ isActive: 1, name: 1 });

module.exports = mongoose.model("Company", companySchema);
