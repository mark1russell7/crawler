// The changelog module of Changesets (`changelog` in .changeset/config.json).
//
// It gives the lines of the default module. The first line that `changeset version` asks for also plans a run of
// scripts/version.ts at the end of the process. At that time Changesets has written the package.json files and the
// changelogs. The version job of the release starts only `pnpm exec changeset version`, so this module is the one place
// where the version pull request can get VERSION, the API reports, server.json and the two changelogs.
import { fileURLToPath } from "node:url";
import changelog from "@changesets/cli/changelog";
import { syncVersion } from "./version.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

let planned = false;

/** This function plans one run of `syncVersion` after a `changeset version` that succeeds. */
const planSync = (): void => {
  if (planned) return;
  planned = true;
  process.on("exit", (code) => {
    if (code !== 0) return;
    const { version, changed } = syncVersion(ROOT, new Date().toISOString().slice(0, 10));
    process.stdout.write(`version ${version}: ${changed.join(", ")}\n`);
  });
};

const functions: typeof changelog = {
  getReleaseLine: (...input) => {
    planSync();
    return changelog.getReleaseLine(...input);
  },
  getDependencyReleaseLine: (...input) => {
    planSync();
    return changelog.getDependencyReleaseLine(...input);
  },
};

export default functions;
