// The tests of scripts/version.ts. Each test works on a copy of the version files in a temporary folder.
//
//   node --test scripts/version.test.ts
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CHANGELOGS,
  LIBRARY_CHANGELOG,
  NO_NOTES,
  PACKAGES,
  SERVER_CHANGELOG,
  addNotes,
  addSection,
  compareVersions,
  serverNotes,
  syncVersion,
  takeSection,
} from "./version.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The files that name the version, from the root of the repository. */
const FILES = [
  ...PACKAGES.flatMap((name) => [
    `packages/${name}/package.json`,
    `packages/${name}/src/version.ts`,
    `packages/${name}/api/index.api.md`,
    `packages/${name}/test/api/public-api.txt`,
  ]),
  "server.json",
  ...CHANGELOGS,
];

let dir = "";
const read = (file: string): string => readFileSync(join(dir, file), "utf8");
const write = (file: string, text: string): void => writeFileSync(join(dir, file), text);
const versionOf = (name: string): unknown =>
  (JSON.parse(read(`packages/${name}/package.json`)) as { version?: unknown }).version;
/** This function sets the version of one package.json, as `npm version` does. */
const bump = (name: string, version: string): void => {
  const file = `packages/${name}/package.json`;
  const manifest = JSON.parse(read(file)) as Record<string, unknown>;
  write(file, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "crawler-version-"));
  for (const file of FILES) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    cpSync(join(ROOT, file), join(dir, file));
  }
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

void describe("compareVersions", () => {
  void it("orders versions by the precedence of SemVer", () => {
    const ordered = [
      "0.2.4",
      "0.2.10",
      "0.3.0-alpha",
      "0.3.0-alpha.1",
      "0.3.0-alpha.beta",
      "0.3.0-beta.2",
      "0.3.0-beta.11",
      "0.3.0-rc.1",
      "0.3.0",
      "1.0.0",
    ];
    for (const [index, version] of ordered.entries()) {
      for (const other of ordered.slice(index + 1)) {
        assert.ok(compareVersions(version, other) < 0, `${version} < ${other}`);
        assert.ok(compareVersions(other, version) > 0, `${other} > ${version}`);
      }
      assert.equal(compareVersions(version, version), 0);
    }
    assert.equal(compareVersions("1.0.0+build.1", "1.0.0"), 0);
  });

  void it("refuses a version that is not SemVer", () => {
    assert.throws(() => compareVersions("1.0", "1.0.0"), /not a SemVer version/);
    assert.throws(() => compareVersions("v1.0.0", "1.0.0"), /not a SemVer version/);
  });
});

void describe("addSection", () => {
  void it("moves the notes of Unreleased into the section of the version", () => {
    const text =
      "# Changelog\n\n## Unreleased\n\n- A fix.\n- A feature.\n\n## 0.2.4 - 2026-10-25\n\n- Old.\n";
    assert.equal(
      addSection(text, "0.3.0", "2026-11-02"),
      "# Changelog\n\n## Unreleased\n\n## 0.3.0 - 2026-11-02\n\n- A fix.\n- A feature.\n\n## 0.2.4 - 2026-10-25\n\n- Old.\n",
    );
  });

  void it("writes one line when Unreleased has no notes, also as the last section", () => {
    assert.equal(
      addSection("# Changelog\n\n## Unreleased\n", "0.3.0", "2026-11-02"),
      `# Changelog\n\n## Unreleased\n\n## 0.3.0 - 2026-11-02\n\n${NO_NOTES}\n`,
    );
  });

  void it("writes the given line when Unreleased has no notes", () => {
    assert.equal(
      addSection("## Unreleased\n\n## 0.2.4\n", "0.3.0", "2026-11-02", "- Other."),
      "## Unreleased\n\n## 0.3.0 - 2026-11-02\n\n- Other.\n\n## 0.2.4\n",
    );
  });

  void it("does not change a changelog that has the section of the version", () => {
    const text = "## Unreleased\n\n- New.\n\n## 0.3.0 - 2026-11-01\n\n- Old.\n";
    assert.equal(addSection(text, "0.3.0", "2026-11-02"), text);
  });

  void it("refuses a changelog with no Unreleased section", () => {
    assert.throws(() => addSection("# Changelog\n", "0.3.0", "2026-11-02"), /no "## Unreleased"/);
  });
});

void describe("takeSection", () => {
  void it("takes the section that Changesets wrote, and its notes with no hash and no title", () => {
    const text =
      "# polite-crawler\n\n## 0.3.0\n\n### Minor Changes\n\n- 1a2b3c4: A feature.\n  Its second line.\n\n### Patch Changes\n\n- 5d6e7f8: A fix.\n- Updated dependencies [1a2b3c4]\n  - polite-crawler@0.3.0\n\n## 0.2.0\n\n- Old.\n";
    assert.deepEqual(takeSection(text, "0.3.0"), {
      text: "# polite-crawler\n\n## 0.2.0\n\n- Old.\n",
      notes: "- A feature.\n  Its second line.\n- A fix.",
    });
  });

  void it("keeps the introduction that follows the section", () => {
    const text =
      "# Changelog\n\n## 0.3.0\n\n### Patch Changes\n\n- 5d6e7f8: A fix.\n\nThe introduction.\n\n## Unreleased\n";
    assert.deepEqual(takeSection(text, "0.3.0"), {
      text: "# Changelog\n\nThe introduction.\n\n## Unreleased\n",
      notes: "- A fix.",
    });
  });

  void it("does not take a section with a date, which a person or this script wrote", () => {
    const text = "## Unreleased\n\n## 0.3.0 - 2026-11-02\n\n- A fix.\n";
    assert.deepEqual(takeSection(text, "0.3.0"), { text, notes: "" });
  });
});

void describe("addNotes", () => {
  void it("adds the notes after the notes of Unreleased", () => {
    const text = "## Unreleased\n\n- Old.\n\n## 0.2.0\n";
    assert.equal(addNotes(text, "- New."), "## Unreleased\n\n- Old.\n- New.\n\n## 0.2.0\n");
    assert.equal(addNotes(text, ""), text);
  });
});

void describe("changeset version", () => {
  // The version job of the release starts only this command, so it must write each place of the version.
  void it("writes the version to each place, and the notes to the two changelogs", () => {
    // Only links to the two packages that the scripts import, never a link to node_modules itself.
    for (const name of ["@changesets/cli", "@mark1russell7/text"]) {
      mkdirSync(dirname(join(dir, "node_modules", name)), { recursive: true });
      symlinkSync(join(ROOT, "node_modules", name), join(dir, "node_modules", name), "junction");
    }
    for (const file of [
      "package.json",
      "pnpm-workspace.yaml",
      "packages/site/package.json",
      ".changeset/config.json",
      "scripts/version.ts",
      "scripts/changeset-changelog.ts",
    ]) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      cpSync(join(ROOT, file), join(dir, file));
    }
    // The formatter step of Changesets starts pnpm, and pnpm can start an install.
    const config = JSON.parse(read(".changeset/config.json")) as Record<string, unknown>;
    write(".changeset/config.json", JSON.stringify({ ...config, format: false }));
    write(".changeset/a-fix.md", '---\n"polite-crawler": patch\n---\n\nA fix of the library.\n');
    const git = (...args: string[]): void => {
      const done = spawnSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args],
        {
          cwd: dir,
          encoding: "utf8",
        },
      );
      assert.equal(done.status, 0, done.stderr);
    };
    git("init", "--quiet", "--initial-branch=main");
    git("add", ".changeset", "package.json");
    git("commit", "--quiet", "--no-gpg-sign", "--message", "The start");

    const old = String(versionOf("polite-crawler"));
    const next = old.replace(/\d+$/, (patch) => String(Number(patch) + 1));
    const run = spawnSync(
      process.execPath,
      [join(ROOT, "node_modules/@changesets/cli/bin.js"), "version"],
      { cwd: dir, encoding: "utf8" },
    );
    assert.equal(run.status, 0, run.stdout + run.stderr);

    for (const name of PACKAGES) {
      assert.equal(versionOf(name), next);
      assert.ok(read(`packages/${name}/src/version.ts`).includes(`VERSION = "${next}";`));
      assert.ok(read(`packages/${name}/api/index.api.md`).includes(`VERSION = "${next}";`));
      assert.ok(read(`packages/${name}/test/api/public-api.txt`).includes(`VERSION = "${next}";`));
    }
    assert.equal(read("server.json").split(`"version": "${next}"`).length, 3);
    // The action of the version pull request reads this file.
    assert.ok(read(LIBRARY_CHANGELOG).includes(`## ${next}\n`));
    const section = (file: string): string =>
      (read(file).split(`\n## ${next} - `)[1] ?? "").split("\n## ")[0] ?? "";
    assert.match(
      section("CHANGELOG.md"),
      /^\d{4}-\d\d-\d\d\n\n(?:- .*\n)*- A fix of the library\.\n$/,
    );
    assert.ok(section(SERVER_CHANGELOG).includes(serverNotes(next)));
    assert.ok(!read(SERVER_CHANGELOG).includes(`## ${next}\n`));
    assert.ok(read(SERVER_CHANGELOG).startsWith("# Changelog\n\nThis file records"));
  });
});

void describe("syncVersion", () => {
  void it("writes the higher version to each place, and a second run changes nothing", () => {
    const old = versionOf("polite-crawler");
    assert.equal(typeof old, "string");
    bump("polite-crawler-mcp", "9.8.7");
    const first = syncVersion(dir, "2026-11-02");
    assert.equal(first.version, "9.8.7");
    // the package.json of polite-crawler-mcp has the version already
    assert.deepEqual(
      [...first.changed].sort(),
      FILES.filter((file) => file !== "packages/polite-crawler-mcp/package.json").sort(),
    );
    for (const name of PACKAGES) {
      assert.equal(versionOf(name), "9.8.7");
      assert.match(read(`packages/${name}/src/version.ts`), /^export const VERSION = "9\.8\.7";$/m);
      assert.match(
        read(`packages/${name}/api/index.api.md`),
        /^export const VERSION = "9\.8\.7";$/m,
      );
      assert.match(
        read(`packages/${name}/test/api/public-api.txt`),
        /^export declare const VERSION = "9\.8\.7";$/m,
      );
    }
    const server = JSON.parse(read("server.json")) as {
      version: string;
      packages: Array<{ version: string }>;
    };
    assert.equal(server.version, "9.8.7");
    assert.deepEqual(
      server.packages.map((item) => item.version),
      ["9.8.7"],
    );
    for (const file of CHANGELOGS) {
      const lines = read(file).split("\n");
      const at = lines.indexOf("## Unreleased");
      assert.deepEqual(lines.slice(at, at + 3), ["## Unreleased", "", "## 9.8.7 - 2026-11-02"]);
    }
    const snapshot = FILES.map(read);
    const second = syncVersion(dir, "2026-11-03");
    assert.deepEqual(second, { version: "9.8.7", changed: [] });
    assert.deepEqual(FILES.map(read), snapshot);
  });

  void it("names the version of the library in the changelog of the server", () => {
    assert.ok(CHANGELOGS.includes(SERVER_CHANGELOG));
    for (const file of CHANGELOGS) writeFileSync(join(dir, file), "# Changelog\n\n## Unreleased\n");
    bump("polite-crawler-mcp", "9.8.7");
    syncVersion(dir, "2026-11-02");
    for (const file of CHANGELOGS) {
      const line = file === SERVER_CHANGELOG ? serverNotes("9.8.7") : NO_NOTES;
      assert.equal(
        read(file),
        `# Changelog\n\n## Unreleased\n\n## 9.8.7 - 2026-11-02\n\n${line}\n`,
      );
    }
    assert.match(serverNotes("9.8.7"), /^- \*\*The server uses polite-crawler 9\.8\.7\.\*\*/);
  });

  void it("takes the higher version also when the other package has it", () => {
    bump("polite-crawler", "9.9.0");
    bump("polite-crawler-mcp", "9.9.0-rc.1");
    assert.equal(syncVersion(dir, "2026-11-02").version, "9.9.0");
    assert.equal(versionOf("polite-crawler-mcp"), "9.9.0");
  });

  void it("keeps the other fields of package.json byte for byte", () => {
    const before = read("packages/polite-crawler/package.json");
    bump("polite-crawler-mcp", "9.8.7");
    syncVersion(dir, "2026-11-02");
    const after = read("packages/polite-crawler/package.json");
    assert.equal(
      after.replace(/"version": "9\.8\.7"/, ""),
      before.replace(/"version": "[^"]*"/, ""),
    );
  });
});
