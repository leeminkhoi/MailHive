import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// OWASP: N = 2^14 with p = 5 costs an attacker as much as larger N, in 16 MB (a Worker has 128 MB).
const OPTIONS = { N: 16384, r: 8, p: 5 };
const KEY_BYTES = 32;

const derive = (password: string, salt: Buffer) =>
	new Promise<Buffer>((resolve, reject) => scrypt(password.normalize("NFKC"), salt, KEY_BYTES, OPTIONS, (error, key) => (error ? reject(error) : resolve(key))));

export async function hashPassword(password: string): Promise<string> {
	const salt = randomBytes(16);
	return `scrypt:${salt.toString("hex")}:${(await derive(password, salt)).toString("hex")}`;
}

/** Without a stored hash (unknown email) the same work is done, so the answer time does not tell which emails exist. */
export async function checkPassword(password: string, stored: string | undefined): Promise<boolean> {
	const [, salt = "", key = ""] = (stored ?? "").split(":");
	const given = await derive(password, Buffer.from(salt, "hex"));
	const expected = Buffer.from(key, "hex");
	return expected.length === KEY_BYTES && timingSafeEqual(given, expected);
}

/** A first password to hand over: 16 characters without look-alikes, about 80 random bits. */
export function temporaryPassword(): string {
	const letters = "abcdefghjkmnpqrstuvwxyz23456789"; // 31
	let password = "";
	while (password.length < 16) {
		for (const byte of randomBytes(32)) if (byte < 248 && password.length < 16) password += letters[byte % 31];
	}
	return password;
}
