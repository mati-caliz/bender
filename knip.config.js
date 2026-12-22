import { standardKnipConfig } from "./knip.standard.mjs";

export default standardKnipConfig({
  // Las entradas que empaqueta scripts/build.mjs: nadie las importa.
  entry: [
    "src/ui/main.tsx!",
    "src/background/service-worker.ts!",
    "src/content/bridge.ts!",
    "src/content/inject.ts!",
    "src/content/design-overlay.ts!",
  ],
});
