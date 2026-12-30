import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { GatewayError } from "../contracts/error.ts";

const maxBytes = 5 * 1024 * 1024;
const directory = join(homedir(), ".modelport-images");
const jpeg = Buffer.from([255, 216, 255]);
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function mediaType(data: Buffer) {
    if (data.subarray(0, 3).equals(jpeg) && data.at(-2) === 255 && data.at(-1) === 217) {
        return "image/jpeg";
    }
    if (data.subarray(0, 8).equals(png) && data.subarray(-8, -4).toString("hex") === "49454e44") {
        return "image/png";
    }
    throw new GatewayError("invalid_image", "Invalid image");
}
export async function checkDirectory() {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const stat = await lstat(directory);
    if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
        throw new GatewayError("unsafe_directory", "Expected a private image directory");
    }
}
export async function referenceImage(filename: string, signal: AbortSignal) {
    if (!/^[a-zA-Z0-9_-]{1,96}\.(?:jpg|jpeg|png)$/i.test(filename)) {
        throw new GatewayError("invalid_filename", "Invalid filename");
    }
    await checkDirectory();
    const path = join(directory, filename);
    const before = await lstat(path);
    if (
        !before.isFile() ||
        before.nlink !== 1 ||
        before.size > maxBytes ||
        (process.getuid && before.uid !== process.getuid())
    ) {
        throw new GatewayError("invalid_reference", "Expected a private image file");
    }
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const after = await file.stat();
        if (before.dev !== after.dev || before.ino !== after.ino || after.nlink !== 1 || !after.isFile()) {
            throw new GatewayError("invalid_reference", "Reference changed");
        }
        signal.throwIfAborted();
        const data = Buffer.alloc(before.size);
        const { bytesRead } = await file.read(data);
        if (bytesRead !== before.size || after.size !== before.size) {
            throw new GatewayError("invalid_reference", "Reference changed");
        }
        return `data:${mediaType(data)};base64,${data.toString("base64")}`;
    } finally {
        await file.close();
    }
}

export async function publishImage(result: string, signal: AbortSignal) {
    await checkDirectory();
    if (result.length > Math.ceil(maxBytes / 3) * 4) {
        throw new GatewayError("invalid_image", "Image too large");
    }
    const data = Buffer.from(result, "base64");
    if (
        !data.length ||
        data.length > maxBytes ||
        data.toString("base64") !== result ||
        mediaType(data) !== "image/jpeg"
    ) {
        throw new GatewayError("invalid_image", "Expected a JPEG");
    }
    signal.throwIfAborted();
    const path = join(directory, `${randomUUID()}.jpg`);
    const file = await open(path, "wx", 0o600);
    try {
        try {
            await file.writeFile(data, { signal });
        } finally {
            await file.close();
        }
        signal.throwIfAborted();
        return path;
    } catch (error) {
        await unlink(path);
        throw error;
    }
}
