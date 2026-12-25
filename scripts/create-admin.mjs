// First admin: node scripts/create-admin.mjs [--remote]   (ADMIN_EMAIL and ADMIN_PASSWORD from .env.setup)
// Run again for the same email = password reset to the one in the file, admin again, logged out everywhere.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { hashPassword } from "../src/password.ts";

const { ADMIN_EMAIL = "", ADMIN_PASSWORD = "" } = { ...parseEnv(readFileSync(".env.setup", "utf8")), ...process.env };
const email = ADMIN_EMAIL.trim().toLowerCase();
if (!/^[^\s@,']+@[^\s@,']+\.[^\s@,']+$/.test(email)) throw new Error("ADMIN_EMAIL in .env.setup is not an email address");
if (ADMIN_PASSWORD.length < 10) throw new Error("ADMIN_PASSWORD in .env.setup: at least 10 characters");

const folder = mkdtempSync(join(tmpdir(), "mailhive-"));
try {
	const file = join(folder, "admin.sql");
	const hash = await hashPassword(ADMIN_PASSWORD);
	writeFileSync(
		file,
		`INSERT INTO users (email, name, role, password_hash, must_change, created_at) VALUES ('${email}', 'Admin', 'admin', '${hash}', 0, '${new Date().toISOString()}')
		ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = excluded.password_hash, must_change = 0, disabled = 0;
		DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = '${email}');`,
	);
	const args = ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "DB", "--yes", "--file", file, ...(process.argv.slice(2).length ? process.argv.slice(2) : ["--local"])];
	execFileSync(process.execPath, args, { stdio: ["ignore", "ignore", "inherit"] });
	console.log("Admin ready.");
} finally {
	rmSync(folder, { recursive: true });
}
