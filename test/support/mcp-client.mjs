import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/** An assistant's view of the server's /mcp. @param {string} baseUrl @param {string} token @param {Record<string, string>} [headers] */
export async function connectMcp(baseUrl, token, headers = {}) {
  const client = new Client({ name: "test-assistant", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", baseUrl), {
    requestInit: { headers: { Authorization: `Bearer ${token}`, ...headers } },
  }));

  /** @param {string} name @param {Record<string, unknown>} [args] */
  async function call(name, args = {}) {
    const result = /** @type {any} */ (await client.callTool({ name, arguments: args }));
    const text = String(result.content.at(0).text);
    assert.ok(text.length <= 16_000, `${name} answered with ${text.length} characters`);
    return { text, isError: !!result.isError };
  }

  return {
    client,
    call,
    /** A reading tool's answer. @param {string} name @param {Record<string, unknown>} [args] */
    async read(name, args) {
      const { text, isError } = await call(name, args);
      assert.equal(isError, false, text);
      return JSON.parse(text);
    },
    /** A change that must work. @param {string} name @param {Record<string, unknown>} [args] */
    async done(name, args) {
      const { text, isError } = await call(name, args);
      assert.equal(isError, false, text);
      return text;
    },
    close: () => client.close(),
  };
}
