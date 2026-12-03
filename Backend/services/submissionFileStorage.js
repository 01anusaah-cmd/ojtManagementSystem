const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const multer = require("multer");

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const DEFAULT_DIRECTORY = path.resolve(
    __dirname,
    "..",
    "private-storage",
    "requirement-submissions"
);
const MIME_TYPES = {
    ".pdf": "application/pdf",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png"
};
const signatures = {
    pdf: Buffer.from("%PDF-"),
    jpg: Buffer.from([0xff, 0xd8, 0xff]),
    png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ole: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    zip: Buffer.from([0x50, 0x4b, 0x03, 0x04])
};

class UploadValidationError extends Error {
    constructor(message) {
        super(message);
        this.name = "UploadValidationError";
        this.statusCode = 400;
    }
}

const isStorageKey = (storageKey) =>
    typeof storageKey === "string" && /^[a-f0-9]{64}$/.test(storageKey);

const cleanOriginalName = (originalName) => {
    if (typeof originalName !== "string") {
        throw new UploadValidationError("A valid original filename is required.");
    }
    const basename = originalName.replace(/\\/g, "/").split("/").pop();
    const cleaned = basename.replace(/[\x00-\x1f\x7f]/g, "_").trim();
    if (!cleaned || cleaned.length > 255) {
        throw new UploadValidationError("Filename must be between 1 and 255 characters.");
    }
    return cleaned;
};

const hasSignature = (extension, buffer) => {
    if (extension === ".pdf") {
        return buffer.subarray(0, signatures.pdf.length).equals(signatures.pdf);
    }
    if (extension === ".jpg" || extension === ".jpeg") {
        return buffer.subarray(0, signatures.jpg.length).equals(signatures.jpg);
    }
    if (extension === ".png") {
        return buffer.subarray(0, signatures.png.length).equals(signatures.png);
    }
    if (extension === ".doc") {
        return buffer.subarray(0, signatures.ole.length).equals(signatures.ole);
    }
    if (extension === ".docx") {
        return buffer.subarray(0, signatures.zip.length).equals(signatures.zip);
    }
    return false;
};

const scanFile = async (filePath, extension) => {
    const hash = crypto.createHash("sha256");
    const headerLength = extension === ".png" || extension === ".doc"
        ? 8
        : extension === ".pdf"
            ? 5
            : extension === ".jpg" || extension === ".jpeg"
                ? 3
                : 4;
    const headerParts = [];
    let headerSize = 0;
    let requiredStrings = [];
    if (extension === ".doc") {
        requiredStrings = [Buffer.from("WordDocument", "utf16le")];
    } else if (extension === ".docx") {
        requiredStrings = [
            Buffer.from("[Content_Types].xml"),
            Buffer.from("word/document.xml")
        ];
    }

    const foundStrings = requiredStrings.map(() => false);
    const maxStringLength = requiredStrings.reduce(
        (maximum, value) => Math.max(maximum, value.length),
        0
    );
    let carry = Buffer.alloc(0);

    for await (const chunk of fs.createReadStream(filePath)) {
        hash.update(chunk);

        if (headerSize < headerLength) {
            const needed = headerLength - headerSize;
            const part = chunk.subarray(0, needed);
            headerParts.push(part);
            headerSize += part.length;
        }

        if (requiredStrings.length) {
            const combined = Buffer.concat([carry, chunk]);
            requiredStrings.forEach((value, index) => {
                if (!foundStrings[index] && combined.includes(value)) {
                    foundStrings[index] = true;
                }
            });
            carry = combined.subarray(Math.max(0, combined.length - maxStringLength + 1));
        }
    }

    return {
        checksum: hash.digest("hex"),
        signatureValid: hasSignature(
            extension,
            Buffer.concat(headerParts)
        ) && foundStrings.every(Boolean)
    };
};

const createSubmissionFileStorage = ({ directory = DEFAULT_DIRECTORY } = {}) => {
    const storageDirectory = path.resolve(directory);
    const getFilePath = (storageKey) => {
        if (!isStorageKey(storageKey)) {
            throw new Error("Invalid private submission storage key.");
        }
        return path.join(storageDirectory, storageKey);
    };

    const createUploadMiddleware = () => {
        const storage = multer.diskStorage({
            destination(_req, _file, callback) {
                fs.promises.mkdir(storageDirectory, { recursive: true, mode: 0o700 })
                    .then(async () => {
                        if (process.platform !== "win32") {
                            await fs.promises.chmod(storageDirectory, 0o700);
                        }
                        callback(null, storageDirectory);
                    })
                    .catch(callback);
            },
            filename(_req, _file, callback) {
                callback(null, crypto.randomBytes(32).toString("hex"));
            }
        });

        return multer({
            storage,
            limits: {
                fileSize: MAX_FILE_SIZE,
                files: 1,
                fields: 0,
                parts: 1
            }
        }).single("file");
    };

    const inspectUploadedFile = async (file) => {
        if (!file || !isStorageKey(file.filename)) {
            throw new UploadValidationError("A valid uploaded file is required.");
        }

        const originalName = cleanOriginalName(file.originalname);
        const extension = path.extname(originalName).toLowerCase();
        const expectedMimeType = MIME_TYPES[extension];
        if (!expectedMimeType) {
            throw new UploadValidationError("Only PDF, DOC, DOCX, JPG, and PNG files are allowed.");
        }
        if (typeof file.mimetype !== "string" ||
            file.mimetype.trim().toLowerCase() !== expectedMimeType) {
            throw new UploadValidationError("File extension and MIME type do not match.");
        }

        const filePath = getFilePath(file.filename);
        const stats = await fs.promises.stat(filePath);
        if (!stats.isFile() || stats.size < 1 || stats.size > MAX_FILE_SIZE) {
            throw new UploadValidationError("File must be between 1 byte and 10 MB.");
        }
        if (process.platform !== "win32") {
            await fs.promises.chmod(filePath, 0o600);
        }

        const scan = await scanFile(filePath, extension);
        if (!scan.signatureValid) {
            throw new UploadValidationError("File content does not match the allowed file type.");
        }

        return {
            storageKey: file.filename,
            originalName,
            mimeType: expectedMimeType,
            size: stats.size,
            checksum: scan.checksum
        };
    };

    const remove = async (storageKey) => {
        try {
            await fs.promises.unlink(getFilePath(storageKey));
        } catch (error) {
            if (error.code !== "ENOENT") {
                throw error;
            }
        }
    };

    const exists = async (storageKey) => {
        if (!isStorageKey(storageKey)) {
            return false;
        }
        try {
            return (await fs.promises.stat(getFilePath(storageKey))).isFile();
        } catch (error) {
            if (error.code === "ENOENT") {
                return false;
            }
            throw error;
        }
    };

    return {
        directory: storageDirectory,
        createUploadMiddleware,
        inspectUploadedFile,
        remove,
        getFilePath,
        exists
    };
};

const defaultFileStorage = createSubmissionFileStorage();

module.exports = {
    MAX_FILE_SIZE,
    UploadValidationError,
    createSubmissionFileStorage,
    defaultFileStorage,
    cleanOriginalName,
    isStorageKey
};
