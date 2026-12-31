import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { ensureWebDist } from "./build.mjs";
import { serveStatic } from "./static-server.mjs";

export const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const WEB_DIST = path.join(ROOT, "web/dist");

// Compare layout boxes before any entrance transform. Only text commands share a width.
export async function assertActionRow(buttons, count, height = 34, { equalWidth = false, stacked = false, transparent = false } = {}) {
  if (equalWidth || transparent) {
    await buttons.page().mouse.move(0, 0);
    await buttons.evaluateAll(async elements => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(resolve));
      await Promise.allSettled(elements.flatMap(el => el.getAnimations()
        .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
        .map(animation => animation.finished)));
    });
  }
  const metrics = await buttons.evaluateAll((elements, vertical) => elements.map(button => {
    const style = getComputedStyle(button);
    return {
      width: button.offsetWidth, background: style.backgroundColor, color: style.color,
      position: vertical ? button.getBoundingClientRect().left : button.offsetTop,
      box: {
        height: button.offsetHeight, font: style.fontSize, weight: style.fontWeight,
        radius: style.borderRadius, border: style.borderWidth, shadow: style.boxShadow, fill: style.backgroundImage,
      },
    };
  }), stacked);
  assert.equal(metrics.length, count, String(buttons));
  for (const { width, background, color, position, box } of metrics) {
    assert.equal(position, metrics[0].position, String(buttons));
    assert.deepEqual(box, {
      height, font: "13px", weight: "500", radius: "6px", border: "0px", shadow: "none", fill: "none",
    }, String(buttons));
    if (equalWidth) assert.equal(width, metrics[0].width, String(buttons));
    if (equalWidth || transparent) {
      assert.equal(background, metrics[0].background, String(buttons));
      assert.equal(color, metrics[0].color, String(buttons));
      assert.equal(background === "rgba(0, 0, 0, 0)", transparent, String(buttons));
    }
  }
}

export async function bootWebApp() {
  try {
    await fs.access(path.join(WEB_DIST, "index.html"));
  } catch {
    ensureWebDist();
  }
  const server = await serveStatic(WEB_DIST, { spaFallback: true });
  // Keep English copy assertions independent of the OS. Chinese scenarios set a context locale.
  const browser = await chromium.launch({ args: ["--lang=en-US"] });
  return {
    browser,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    async close() {
      await browser.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
