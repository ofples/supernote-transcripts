import { cleanupExtension } from "./builtins/cleanup";
import { diagramsExtension } from "./builtins/diagrams";
import { equationsExtension } from "./builtins/equations";
import { createBuiltinInputs } from "./builtins/inputs";
import { summaryExtension } from "./builtins/summary";

/** The sole composition point for bundled readers and processors. */
export function createBuiltinExtensions(host: Parameters<typeof createBuiltinInputs>[0]) {
  const readers = createBuiltinInputs(host);
  return {
    definitions: [...readers.definitions, equationsExtension, diagramsExtension, cleanupExtension, summaryExtension],
    dispose: () => readers.dispose(),
  };
}
