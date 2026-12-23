
const crypto = require("crypto");

const algorithm = "aes-256-gcm";

function getKey() {
    const secret = process.env.MP_ENCRYPTION_KEY;

    if (!secret || !/^[a-fA-F0-9]{64}$/.test(secret)) {
        throw new Error("MP_ENCRYPTION_KEY inválida ou não configurada.");
    }

    return Buffer.from(secret, "hex");
}

function encrypt(text) {
    const iv = crypto.randomBytes(12);

    const cipher = crypto.createCipheriv(
        algorithm,
        getKey(),
        iv
    );

    const encrypted = Buffer.concat([
        cipher.update(text, "utf8"),
        cipher.final()
    ]);

    const authTag = cipher.getAuthTag();

    return [
        iv.toString("hex"),
        authTag.toString("hex"),
        encrypted.toString("hex")
    ].join(":");
}

function decrypt(encryptedText) {
    const [ivHex, authTagHex, encryptedHex] =
        encryptedText.split(":");

    if (!ivHex || !authTagHex || !encryptedHex) {
        throw new Error("Dados criptografados inválidos.");
    }

    const decipher = crypto.createDecipheriv(
        algorithm,
        getKey(),
        Buffer.from(ivHex, "hex")
    );

    decipher.setAuthTag(Buffer.from(authTagHex, "hex"));

    const decrypted = Buffer.concat([
        decipher.update(Buffer.from(encryptedHex, "hex")),
        decipher.final()
    ]);

    return decrypted.toString("utf8");
}

module.exports = {
    encrypt,
    decrypt
};
