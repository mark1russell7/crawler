// The files of one package that a bundle keeps, read from the metafile of esbuild.
//
// The smoke test uses it to hold the part of `@mark1russell7/quantity` that the quota gates of
// `polite-crawler/api` bundle. The limiter of `@mark1russell7/service` converts only times and
// counts, so it imports the entry `@mark1russell7/quantity/time`. The bundle keeps the engine of
// the unit system (`system`) and the tables of the time units (`time-atoms`, `dimensions`, `time`).
// It must not keep the table of all units (`units`), the parser of amounts (`parse`), the text of
// an amount (`format`), the amount (`quantity`) or the schema (`schema`). These files add size, and
// the limiter does not need them.

/** One output of the metafile of esbuild: the bytes that each input gives to it. */
export interface BundleOutput {
  readonly inputs: Readonly<Record<string, { readonly bytesInOutput: number }>>;
}

/**
 * This function gives the inputs that have bytes in the bundle. The list `metafile.inputs` also has
 * each file that esbuild read and then dropped, so it does not tell what a bundle keeps.
 */
export const keptInputs = (outputs: Readonly<Record<string, BundleOutput>>): string[] =>
  Object.values(outputs).flatMap((output) =>
    Object.entries(output.inputs)
      .filter(([, input]) => input.bytesInOutput > 0)
      .map(([file]) => file),
  );

/** This function gives the files of one package in the inputs of a bundle, without their folder and their extension. */
export const filesOfPackage = (inputs: readonly string[], name: string): string[] => {
  const marker = `/node_modules/${name}/`;
  const files = new Set<string>();
  for (const input of inputs) {
    const path = `/${input.replaceAll("\\", "/")}`;
    const at = path.lastIndexOf(marker);
    if (at < 0) continue;
    files.add(
      path
        .slice(at + marker.length)
        .replace(/^build\//, "")
        .replace(/\.[cm]?js$/, ""),
    );
  }
  return [...files].sort();
};

/** These are the files of `@mark1russell7/quantity` that the entry `@mark1russell7/quantity/time` keeps in a bundle. */
export const QUANTITY_TIME_FILES: readonly string[] = [
  "dimensions",
  "system",
  "time",
  "time-atoms",
];

/** This function gives the files of the package that a bundle keeps and that the list `allowed` does not name. */
export const unexpectedFiles = (
  inputs: readonly string[],
  name: string,
  allowed: readonly string[],
): string[] => filesOfPackage(inputs, name).filter((file) => !allowed.includes(file));
