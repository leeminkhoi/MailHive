import { Hono } from "hono";
import { csrf } from "hono/csrf";
import { ai } from "./ai";
import { type AppEnv, auth, requireOwnPassword, requireUser } from "./auth";
import { dash } from "./dash";
import { domainHook, domains } from "./domains";
import { drafts } from "./drafts";
import { folders } from "./folders";
import { keys } from "./keys";
import { mailbox } from "./mailbox";
import { push } from "./push";
import { rules } from "./rules";
import { users } from "./users";

export const app = new Hono<AppEnv>();

app.use("/api/*", csrf(), async (c, next) => {
	await next();
	c.header("Cache-Control", "private, no-store");
});

app.onError((error, c) => {
	if ("getResponse" in error) return error.getResponse();
	console.error(c.req.method, c.req.path, error);
	return c.json({ error: "Server error" }, 500);
});

app.route("/api", auth); // login, logout, me, password
app.route("/api/hook/domain", domainHook); // opened by an API key; the last route without a login
app.use("/api/*", requireUser, requireOwnPassword);

app.route("/api", folders);
app.route("/api", mailbox);
app.route("/api/dash", dash);
app.route("/api/push", push);
app.route("/api/rules", rules);
app.route("/api/drafts", drafts);
app.route("/api/users", users);
app.route("/api/admin/domains", domains);
app.route("/api/admin/keys", keys);
app.route("/api/admin/ai", ai);
