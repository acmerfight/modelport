import { accessScope } from "@modelport/contracts";
import { Fault } from "../domain/error.ts";

const utf = new TextEncoder();
const encode = (v: Uint8Array) => btoa(String.fromCharCode(...v));
const decode = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));
export const token = () => Array.from(random(32), (n) => n.toString(16).padStart(2, "0")).join("");
export async function digest(value: string) {
    return encode(new Uint8Array(await crypto.subtle.digest("SHA-256", utf.encode(value))));
}
// 网络中断后再次开通时，用同一份服务凭证找回已创建的会员。
export async function webKey(secret: string, email: string) {
    const key = await crypto.subtle.importKey("raw", utf.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
        "sign",
    ]);
    const bytes = await crypto.subtle.sign("HMAC", key, utf.encode("modelport:web:v1\n" + email));
    return "sk-web-" + Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, "0")).join("");
}
export async function verifyAccess(key: string | undefined, header: string | null, id: number, binding: string) {
    if (!key || !/^mp-admin-[a-f0-9]{64}$/.test(key)) {
        throw new Fault(503, "configuration");
    }
    const proof = header?.match(/^Bearer ([A-Za-z0-9+/]{43}=)$/)?.[1];
    if (!proof) {
        return false;
    }
    const verifier = await crypto.subtle.importKey("raw", utf.encode(key), { name: "HMAC", hash: "SHA-256" }, false, [
        "verify",
    ]);
    return crypto.subtle.verify("HMAC", verifier, decode(proof), utf.encode(accessScope(id, binding)));
}
async function derive(password: string, salt: Uint8Array<ArrayBuffer>) {
    const source = await crypto.subtle.importKey("raw", utf.encode(password), "PBKDF2", false, ["deriveBits"]);
    return new Uint8Array(
        await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", iterations: 100000, salt }, source, 256),
    );
}
export async function hashPassword(password: string) {
    const salt = random(16);
    return encode(salt) + "." + encode(await derive(password, salt));
}
export async function verify(password: string, hash: string) {
    const [salt, stored] = hash.split(".");
    const actual = await derive(password, salt ? decode(salt) : new Uint8Array(16));
    const expected = stored ? decode(stored) : new Uint8Array(32);
    let difference = 0;
    for (const [i, value] of actual.entries()) {
        difference |= value ^ (expected[i] ?? 0);
    }
    return Boolean(stored) && expected.length === actual.length && difference === 0;
}
async function secretKey(secret: string) {
    if (secret.length < 32) {
        throw new Fault(503, "configuration");
    }
    return crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", utf.encode(secret)), "AES-GCM", false, [
        "encrypt",
        "decrypt",
    ]);
}
export async function protect(secret: string, name: string, value: string) {
    const iv = random(12);
    const body = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: utf.encode(name) },
        await secretKey(secret),
        utf.encode(value),
    );
    return { cipher: encode(iv) + "." + encode(new Uint8Array(body)), digest: await digest(value) };
}
export async function reveal(secret: string, name: string, cipher: string) {
    const [iv, body] = cipher.split(".");
    if (!iv || !body) {
        throw new Fault(503, "configuration");
    }
    const buf = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: decode(iv), additionalData: utf.encode(name) },
        await secretKey(secret),
        decode(body),
    );
    return new TextDecoder().decode(buf);
}
