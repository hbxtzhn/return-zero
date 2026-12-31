import { scanFolder } from "./local-scan.js";

self.onmessage = async ({ data }) => {
  try {
    self.postMessage(await scanFolder(data));
  } catch (error) {
    self.postMessage({ error: error?.name || "Error" });
  }
};
