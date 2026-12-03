const express = require("express");
const protect = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");
const {
    getCompanies,
    createCompany,
    getCompanyById,
    updateCompany,
    deactivateCompany
} = require("../controllers/companyControllers");

const router = express.Router();

router.get("/", protect, authorizeRoles("teacher"), getCompanies);
router.post("/", protect, authorizeRoles("teacher"), createCompany);
router.get("/:id", protect, authorizeRoles("teacher"), getCompanyById);
router.patch("/:id", protect, authorizeRoles("teacher"), updateCompany);
router.delete("/:id", protect, authorizeRoles("teacher"), deactivateCompany);

module.exports = router;
