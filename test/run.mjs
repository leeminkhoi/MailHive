// Windows: from a folder opened as "c:\..." Vitest loads itself twice ("failed to find the runner"). Use the real "C:\...".
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";

const root = realpathSync.native(process.cwd()).replace(/^[a-z]:/, (drive) => drive.toUpperCase());
const { status } = spawnSync(process.execPath, [`${root}/node_modules/vitest/vitest.mjs`, "run", ...process.argv.slice(2)], { cwd: root, stdio: "inherit" });
process.exit(status ?? 1);
