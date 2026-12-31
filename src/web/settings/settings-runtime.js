import { createModelSettings } from "./model-settings.js";

export function createWebSettingsRuntime(options) {
  return { controller: createModelSettings(options) };
}
