#!/usr/bin/env node
// Minimal game tool server for the stopwatch test (tool variant only).
// Speaks the Model Context Protocol over standard input/output and offers a
// single tool, `act`, that accepts one order and answers "ok". No dependencies.

import { createInterface } from "node:readline";

const ACT_TOOL = {
  name: "act",
  description: "Give your champion exactly one order for this tick.",
  inputSchema: {
    type: "object",
    properties: {
      order: { type: "string", enum: ["move", "cast", "hold"] },
      to: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "Move destination [x, y]" },
      ability: { type: "string", enum: ["Fire Bolt", "Blink", "Stone Skin"] },
      target: {
        description: 'Cast target: "enemy", "self" or a point [x, y]',
        anyOf: [
          { type: "string", enum: ["enemy", "self"] },
          { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
        ],
      },
      say: { type: "string", description: "Speech bubble, at most 12 words" },
    },
    required: ["order"],
  },
};

const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");

createInterface({ input: process.stdin }).on("line", (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return;
  }
  if (request.id === undefined) return; // notification, no reply expected
  const reply = (result) => send({ jsonrpc: "2.0", id: request.id, result });
  switch (request.method) {
    case "initialize":
      return reply({
        protocolVersion: request.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "game", version: "0.0.1" },
      });
    case "tools/list":
      return reply({ tools: [ACT_TOOL] });
    case "tools/call":
      return reply({ content: [{ type: "text", text: "ok" }] });
    case "ping":
      return reply({});
    default:
      return send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Method not found" } });
  }
});
