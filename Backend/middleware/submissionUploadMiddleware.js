const multer = require("multer");
const { defaultFileStorage } = require("../services/submissionFileStorage");

const uploadSubmissionFile = defaultFileStorage.createUploadMiddleware();

const handleUploadError = (error, _req, res, next) => {
    if (!error) {
        return next();
    }
    if (error instanceof multer.MulterError) {
        if (error.code === "LIMIT_FILE_SIZE") {
            return res.status(413).json({ message: "File exceeds the 10 MB upload limit." });
        }
        return res.status(400).json({ message: "Upload must contain exactly one file field named file." });
    }
    console.error("Requirement file upload middleware failed.", error);
    return res.status(500).json({ message: "The upload could not be processed." });
};

module.exports = { uploadSubmissionFile, handleUploadError };
