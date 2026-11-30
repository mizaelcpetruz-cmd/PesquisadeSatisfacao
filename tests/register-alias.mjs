import { registerHooks } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");
const srcRoot = path.join(projectRoot, "src");
const mockEnvUrl = pathToFileURL(path.join(__dirname, "mocks", "test-env.ts")).href;

const MOCKED_SPECIFIERS = new Set([
  "@/integrations/supabase/client.server",
  "@/integrations/zenvia/zenvia.server",
  "@/integrations/email/email.server",
  "@/core/security/rate-limiter",
]);

function resolveCandidate(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.js"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return pathToFileURL(candidate).href;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (MOCKED_SPECIFIERS.has(specifier)) {
      return { url: mockEnvUrl, shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const targetPath = path.join(srcRoot, specifier.slice(2));
      const resolvedUrl = resolveCandidate(targetPath);
      if (resolvedUrl) {
        return { url: resolvedUrl, shortCircuit: true };
      }
    } else if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL &&
      context.parentURL.startsWith("file:")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const targetPath = path.resolve(parentDir, specifier);
      const resolvedUrl = resolveCandidate(targetPath);
      if (resolvedUrl) {
        return { url: resolvedUrl, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});
