export const speechTimeout = 120000;
export class MediaError extends Error {
    readonly code: "audioFail" | "cannotRead" | "duration" | "fileLimit" | "format" | "noSpeech" | "pdfLimit";
    constructor(code: MediaError["code"]) {
        super(code);
        this.code = code;
    }
}
