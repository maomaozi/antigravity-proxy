import { getProxyConfig } from "../../src/config/manager";
import type { ModelsConfig } from "../../src/config/types";

// An explicit historical policy for tests exercising captured pre-retirement
// wire formats and saved account snapshots.
export function legacyModelFixtures() {
  let previous: string[] | undefined;
  let originalModels: ModelsConfig;
  return {
    enable() {
      originalModels = getProxyConfig().models;
      previous = originalModels.retiredModels;
      originalModels.retiredModels = [];
    },
    restore() {
      originalModels.retiredModels = previous;
      getProxyConfig().models.retiredModels = previous;
    },
  };
}
