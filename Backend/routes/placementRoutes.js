const express = require("express");
const protect = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");
const {
    getPlacements,
    createPlacement,
    updatePlacement,
    getMyPlacement
} = require("../controllers/placementControllers");

const router = express.Router();

router.get("/me", protect, authorizeRoles("student"), getMyPlacement);
router.get("/", protect, authorizeRoles("teacher"), getPlacements);
router.post("/", protect, authorizeRoles("teacher"), createPlacement);
router.patch("/:id", protect, authorizeRoles("teacher"), updatePlacement);

module.exports = router;
