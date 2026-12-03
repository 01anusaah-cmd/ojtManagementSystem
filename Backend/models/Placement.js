const mongoose = require("mongoose");

const isCalendarDate = (value) => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const placementSchema = new mongoose.Schema(
    {
        student: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Student",
            required: true
        },

        company: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Company",
            required: true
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

        startDate: {
            type: String,
            required: true,
            validate: {
                validator: isCalendarDate,
                message: "Start date must be a valid YYYY-MM-DD date."
            }
        },

        endDate: {
            type: String,
            default: null,
            validate: {
                validator: (value) => value === null || isCalendarDate(value),
                message: "End date must be a valid YYYY-MM-DD date."
            }
        },

        status: {
            type: String,
            enum: ["active", "completed", "transferred"],
            default: "active",
            required: true
        },

        assignedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        }
    },
    {
        timestamps: true
    }
);

placementSchema.pre("validate", function validatePlacementDates() {
    if (this.status === "active" && this.endDate) {
        this.invalidate("endDate", "An active placement cannot have an end date.");
    }
    if (this.status !== "active" && !this.endDate) {
        this.invalidate("endDate", "A completed or transferred placement requires an end date.");
    }
    if (this.endDate && this.startDate && this.endDate < this.startDate) {
        this.invalidate("endDate", "End date cannot be before start date.");
    }
});

placementSchema.index(
    { student: 1 },
    {
        unique: true,
        partialFilterExpression: { status: "active" }
    }
);
placementSchema.index({ student: 1, startDate: -1 });
placementSchema.index({ company: 1, status: 1 });

module.exports = mongoose.model("Placement", placementSchema);
