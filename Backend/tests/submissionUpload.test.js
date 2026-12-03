const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const test = require("node:test");
const {
    createSubmissionFileStorage,
    MAX_FILE_SIZE
} = require("../services/submissionFileStorage");
const { handleUploadError } = require("../middleware/submissionUploadMiddleware");
const {
    createSubmissionControllers
} = require("../controllers/submissionControllers");

const userId = "a".repeat(24);
const studentId = "b".repeat(24);
const otherStudentId = "c".repeat(24);
const requirementId = "d".repeat(24);
const submissionId = "e".repeat(24);

const makeResponse = () => ({
    statusCode: 200,
    body: undefined,
    headers: {},
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(body) {
        this.body = body;
        return this;
    },
    set(name, value) {
        this.headers[name.toLowerCase()] = value;
        return this;
    },
    type(value) {
        this.headers["content-type"] = value;
        return this;
    },
    download(filePath, filename, callback) {
        this.downloadCall = { filePath, filename };
        callback();
        return this;
    },
    destroy(error) {
        this.destroyedWith = error;
    }
});

const queryFor = (value) => ({
    sort() {
        return this;
    },
    select() {
        return Promise.resolve(value);
    }
});

const makeStorage = (overrides = {}) => {
    const calls = { removed: [], inspected: [] };
    const storage = {
        async inspectUploadedFile(file) {
            calls.inspected.push(file);
            return {
                storageKey: file.filename,
                originalName: file.originalname,
                mimeType: file.mimetype,
                size: file.size || 123,
                checksum: "f".repeat(64)
            };
        },
        async remove(key) {
            calls.removed.push(key);
        },
        async exists() {
            return true;
        },
        getFilePath(key) {
            return `private/${key}`;
        },
        ...overrides
    };
    return { storage, calls };
};

const makeUploadRequest = (overrides = {}) => ({
    params: { id: requirementId },
    user: { id: userId, role: "student" },
    file: {
        filename: "f".repeat(64),
        originalname: "submission.pdf",
        mimetype: "application/pdf",
        size: 123
    },
    ...overrides
});

const makeSubmissionModels = ({
    requirement = { _id: requirementId, isActive: true },
    student = { _id: studentId },
    blockingSubmission = null,
    latestAttempt = null,
    create
} = {}) => ({
    RequirementModel: {
        findOne() {
            return queryFor(requirement);
        },
        async exists() {
            return Boolean(requirement);
        }
    },
    StudentModel: {
        findOne() {
            return queryFor(student);
        }
    },
    SubmissionModel: {
        findOne(filter) {
            if (filter.status) {
                return queryFor(blockingSubmission);
            }
            return queryFor(latestAttempt);
        },
        async create(document) {
            if (create) {
                return create(document);
            }
            return { _id: submissionId, ...document };
        }
    }
});

const startUploadServer = async (storage, handler) => {
    const app = express();
    app.post(
        "/upload",
        storage.createUploadMiddleware(),
        handleUploadError,
        handler
    );
    const server = await new Promise((resolve) => {
        const listeningServer = app.listen(0, "127.0.0.1", () => resolve(listeningServer));
    });
    const { port } = server.address();
    return { server, url: `http://127.0.0.1:${port}/upload` };
};

const submitForm = (url, { filename, mimeType, contents }) => {
    const form = new FormData();
    form.append("file", new Blob([contents], { type: mimeType }), filename);
    return fetch(url, { method: "POST", body: form });
};

test("multipart upload accepts supported types, stores random names, and hashes content", async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ojt-private-upload-"));
    const storage = createSubmissionFileStorage({ directory });
    const inspected = [];
    const { server, url } = await startUploadServer(storage, async (req, res) => {
        try {
            inspected.push(await storage.inspectUploadedFile(req.file));
            return res.status(201).json({ accepted: true });
        } catch (error) {
            await storage.remove(req.file.filename);
            return res.status(error.statusCode || 500).json({ message: error.message });
        }
    });
    t.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        await fs.rm(directory, { recursive: true, force: true });
    });

    const allowedFiles = [
        {
            filename: "agreement.pdf",
            mimeType: "application/pdf",
            contents: Buffer.from("%PDF-1.7\nsample")
        },
        {
            filename: "letter.doc",
            mimeType: "application/msword",
            contents: Buffer.concat([
                Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
                Buffer.from("WordDocument", "utf16le")
            ])
        },
        {
            filename: "letter.docx",
            mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            contents: Buffer.concat([
                Buffer.from([0x50, 0x4b, 0x03, 0x04]),
                Buffer.from("[Content_Types].xml word/document.xml")
            ])
        },
        {
            filename: "photo.jpg",
            mimeType: "image/jpeg",
            contents: Buffer.from([0xff, 0xd8, 0xff, 0xd9])
        },
        {
            filename: "photo.png",
            mimeType: "image/png",
            contents: Buffer.concat([
                Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
                Buffer.from("image")
            ])
        }
    ];

    for (const upload of allowedFiles) {
        const response = await submitForm(url, upload);
        const body = await response.json();
        assert.equal(response.status, 201, `${upload.filename}: ${JSON.stringify(body)}`);
        assert.deepEqual(body, { accepted: true });
    }

    assert.equal(inspected.length, allowedFiles.length);
    for (let index = 0; index < inspected.length; index++) {
        const metadata = inspected[index];
        assert.match(metadata.storageKey, /^[a-f0-9]{64}$/);
        assert.notEqual(metadata.storageKey, allowedFiles[index].filename);
        assert.equal(metadata.originalName, allowedFiles[index].filename);
        assert.equal(
            metadata.checksum,
            crypto.createHash("sha256").update(allowedFiles[index].contents).digest("hex")
        );
        assert.equal(path.dirname(storage.getFilePath(metadata.storageKey)), directory);
    }
});

test("multipart upload rejects invalid extensions and MIME mismatches", async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ojt-invalid-upload-"));
    const storage = createSubmissionFileStorage({ directory });
    const { server, url } = await startUploadServer(storage, async (req, res) => {
        try {
            await storage.inspectUploadedFile(req.file);
            return res.status(201).json({ accepted: true });
        } catch (error) {
            await storage.remove(req.file.filename);
            return res.status(error.statusCode || 500).json({ message: error.message });
        }
    });
    t.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        await fs.rm(directory, { recursive: true, force: true });
    });

    const invalidExtension = await submitForm(url, {
        filename: "script.exe",
        mimeType: "application/pdf",
        contents: Buffer.from("%PDF-1.7")
    });
    assert.equal(invalidExtension.status, 400);

    const mismatchedMime = await submitForm(url, {
        filename: "image.png",
        mimeType: "application/pdf",
        contents: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    });
    assert.equal(mismatchedMime.status, 400);
    assert.deepEqual(await fs.readdir(directory), []);
});

test("multipart upload rejects invalid signatures and cleans the private file", async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ojt-signature-upload-"));
    const storage = createSubmissionFileStorage({ directory });
    const { server, url } = await startUploadServer(storage, async (req, res) => {
        try {
            await storage.inspectUploadedFile(req.file);
            return res.status(201).json({ accepted: true });
        } catch (error) {
            await storage.remove(req.file.filename);
            return res.status(error.statusCode || 500).json({ message: error.message });
        }
    });
    t.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        await fs.rm(directory, { recursive: true, force: true });
    });

    const response = await submitForm(url, {
        filename: "not-a-pdf.pdf",
        mimeType: "application/pdf",
        contents: Buffer.from("not actually a PDF")
    });

    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /content does not match/);
    assert.deepEqual(await fs.readdir(directory), []);
});

test("multipart middleware enforces the 10 MB limit and cleans partial uploads", async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ojt-large-upload-"));
    const storage = createSubmissionFileStorage({ directory });
    const { server, url } = await startUploadServer(storage, async (_req, res) => (
        res.status(201).json({ accepted: true })
    ));
    t.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        await fs.rm(directory, { recursive: true, force: true });
    });

    const response = await submitForm(url, {
        filename: "too-large.pdf",
        mimeType: "application/pdf",
        contents: Buffer.alloc(MAX_FILE_SIZE + 1, 0x41)
    });

    assert.equal(response.status, 413);
    assert.deepEqual(await fs.readdir(directory), []);
});

test("submission creation stores a pending attempt and uses the authenticated Student profile", async () => {
    let created;
    const models = makeSubmissionModels({
        create: async (document) => {
            created = document;
            return { _id: submissionId, ...document };
        }
    });
    const { storage } = makeStorage();
    const controllers = createSubmissionControllers({ ...models, FileStorage: storage });
    const response = makeResponse();

    await controllers.submitRequirement(makeUploadRequest({
        body: { student: otherStudentId, status: "approved", reviewedBy: otherStudentId }
    }), response);

    assert.equal(response.statusCode, 201);
    assert.equal(created.student, studentId);
    assert.equal(created.status, "pending");
    assert.equal(created.reviewedBy, undefined);
    assert.equal(created.attemptNumber, 1);
    assert.equal("storageKey" in response.body, false);
});

test("inactive requirements and missing student profiles reject and clean uploads", async () => {
    const inactiveModels = makeSubmissionModels({
        requirement: null
    });
    inactiveModels.RequirementModel.exists = async () => true;
    const inactiveStorage = makeStorage();
    const inactiveResponse = makeResponse();
    await createSubmissionControllers({
        ...inactiveModels,
        FileStorage: inactiveStorage.storage
    }).submitRequirement(makeUploadRequest(), inactiveResponse);
    assert.equal(inactiveResponse.statusCode, 409);
    assert.deepEqual(inactiveStorage.calls.removed, ["f".repeat(64)]);

    const missingRequirementModels = makeSubmissionModels({ requirement: null });
    const missingRequirementStorage = makeStorage();
    const missingRequirementResponse = makeResponse();
    await createSubmissionControllers({
        ...missingRequirementModels,
        FileStorage: missingRequirementStorage.storage
    }).submitRequirement(makeUploadRequest(), missingRequirementResponse);
    assert.equal(missingRequirementResponse.statusCode, 404);
    assert.deepEqual(missingRequirementStorage.calls.removed, ["f".repeat(64)]);

    const missingStudentModels = makeSubmissionModels({ student: null });
    const studentStorage = makeStorage();
    const studentResponse = makeResponse();
    await createSubmissionControllers({
        ...missingStudentModels,
        FileStorage: studentStorage.storage
    }).submitRequirement(makeUploadRequest(), studentResponse);
    assert.equal(studentResponse.statusCode, 404);
    assert.deepEqual(studentStorage.calls.removed, ["f".repeat(64)]);
});

test("pending and approved submissions block replacement attempts", async () => {
    for (const [status, expectedStatus, expectedMessage] of [
        ["pending", 409, /pending review/],
        ["approved", 409, /approved submission cannot be replaced/]
    ]) {
        const models = makeSubmissionModels({
            blockingSubmission: { _id: submissionId, status }
        });
        const storage = makeStorage();
        const response = makeResponse();

        await createSubmissionControllers({
            ...models,
            FileStorage: storage.storage
        }).submitRequirement(makeUploadRequest(), response);

        assert.equal(response.statusCode, expectedStatus);
        assert.match(response.body.message, expectedMessage);
        assert.deepEqual(storage.calls.removed, ["f".repeat(64)]);
    }
});

test("a rejected attempt can be replaced only with the next attempt number", async () => {
    let created;
    const models = makeSubmissionModels({
        latestAttempt: { attemptNumber: 3 },
        create: async (document) => {
            created = document;
            return { _id: submissionId, ...document };
        }
    });
    const storage = makeStorage();
    const response = makeResponse();

    await createSubmissionControllers({
        ...models,
        FileStorage: storage.storage
    }).submitRequirement(makeUploadRequest(), response);

    assert.equal(response.statusCode, 201);
    assert.equal(created.attemptNumber, 4);
    assert.equal(created.status, "pending");
    assert.deepEqual(storage.calls.removed, []);
});

test("concurrent unique-attempt conflicts return 409 and remove the uploaded file", async () => {
    const models = makeSubmissionModels({
        create: async () => {
            const error = new Error("duplicate attempt");
            error.code = 11000;
            throw error;
        }
    });
    const storage = makeStorage();
    const response = makeResponse();

    await createSubmissionControllers({
        ...models,
        FileStorage: storage.storage
    }).submitRequirement(makeUploadRequest(), response);

    assert.equal(response.statusCode, 409);
    assert.match(response.body.message, /created concurrently/);
    assert.deepEqual(storage.calls.removed, ["f".repeat(64)]);
});

test("database failure removes the stored file and returns an error", async () => {
    const models = makeSubmissionModels({
        create: async () => {
            throw new Error("database unavailable");
        }
    });
    const storage = makeStorage();
    const response = makeResponse();

    await createSubmissionControllers({
        ...models,
        FileStorage: storage.storage
    }).submitRequirement(makeUploadRequest(), response);

    assert.equal(response.statusCode, 500);
    assert.equal(response.body.message, "Failed to save the submission.");
    assert.deepEqual(storage.calls.removed, ["f".repeat(64)]);
});

test("teacher can download any existing file with safe private response headers", async () => {
    let studentLookup = false;
    const storage = makeStorage();
    const controllers = createSubmissionControllers({
        SubmissionModel: {
            findById() {
                return {
                    select: async () => ({
                        student: studentId,
                        storageKey: "f".repeat(64),
                        originalName: "../../unsafe\r\nname.pdf",
                        mimeType: "application/pdf"
                    })
                };
            }
        },
        StudentModel: {
            findOne() {
                studentLookup = true;
                return queryFor(null);
            }
        },
        FileStorage: storage.storage
    });
    const response = makeResponse();

    await controllers.getSubmissionFile(
        { params: { id: submissionId }, user: { id: userId, role: "teacher" } },
        response
    );

    assert.equal(studentLookup, false);
    assert.deepEqual(response.downloadCall, {
        filePath: `private/${"f".repeat(64)}`,
        filename: ".._.._unsafe__name.pdf"
    });
    assert.equal(response.headers["cache-control"], "private, no-store");
    assert.equal(response.headers["x-content-type-options"], "nosniff");
    assert.equal(response.statusCode, 200);
});

test("students can download only their own submission files", async () => {
    const storage = makeStorage();
    const submission = {
        student: studentId,
        storageKey: "f".repeat(64),
        originalName: "document.pdf",
        mimeType: "application/pdf"
    };
    const makeControllers = (ownerId) => createSubmissionControllers({
        SubmissionModel: {
            findById() {
                return { select: async () => submission };
            }
        },
        StudentModel: {
            findOne(filter) {
                assert.deepEqual(filter, { user: userId, isActive: { $ne: false } });
                return queryFor({ _id: ownerId });
            }
        },
        FileStorage: storage.storage
    });

    const ownerResponse = makeResponse();
    await makeControllers(studentId).getSubmissionFile(
        { params: { id: submissionId }, user: { id: userId, role: "student" } },
        ownerResponse
    );
    assert.ok(ownerResponse.downloadCall);

    const otherOwnerResponse = makeResponse();
    await makeControllers(otherStudentId).getSubmissionFile(
        { params: { id: submissionId }, user: { id: userId, role: "student" } },
        otherOwnerResponse
    );
    assert.equal(otherOwnerResponse.statusCode, 404);
    assert.equal(otherOwnerResponse.downloadCall, undefined);
});

test("missing submission records and missing physical files return 404", async () => {
    const noRecordControllers = createSubmissionControllers({
        SubmissionModel: {
            findById() {
                return { select: async () => null };
            }
        },
        FileStorage: makeStorage().storage
    });
    const noRecordResponse = makeResponse();

    await noRecordControllers.getSubmissionFile(
        { params: { id: submissionId }, user: { id: userId, role: "teacher" } },
        noRecordResponse
    );
    assert.equal(noRecordResponse.statusCode, 404);

    const missingFileControllers = createSubmissionControllers({
        SubmissionModel: {
            findById() {
                return {
                    select: async () => ({
                        student: studentId,
                        storageKey: "f".repeat(64),
                        originalName: "document.pdf",
                        mimeType: "application/pdf"
                    })
                };
            }
        },
        FileStorage: makeStorage({ exists: async () => false }).storage
    });
    const missingFileResponse = makeResponse();

    await missingFileControllers.getSubmissionFile(
        { params: { id: submissionId }, user: { id: userId, role: "teacher" } },
        missingFileResponse
    );
    assert.equal(missingFileResponse.statusCode, 404);
    assert.equal(missingFileResponse.downloadCall, undefined);
});
