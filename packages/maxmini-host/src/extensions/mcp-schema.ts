import { isDeepStrictEqual } from "node:util";

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function matchesType(type: unknown, value: unknown): boolean {
  switch (type) {
    case "object": return isObject(value);
    case "array": return Array.isArray(value);
    case "null": return value === null;
    case "integer": return Number.isInteger(value);
    case "number": return Number.isFinite(value);
    case "boolean": case "string": return typeof value === type;
    default: return false;
  }
}

// Check the structural JSON Schema subset used by agent tools before sending any RPC.
export function matchesMcpSchema(schema: unknown, value: unknown, depth = 0): boolean {
  if (depth === 0 && !isObject(value)) return false;
  if (typeof schema === "boolean") return schema;
  if (depth > 64 || !isObject(schema)) return false;
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some(type => matchesType(type, value))) return false;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some(v => isDeepStrictEqual(v, value))) return false;
  if (Object.hasOwn(schema, "const") && !isDeepStrictEqual(schema.const, value)) return false;
  if (Array.isArray(value) && schema.items !== undefined) {
    return value.every(v => matchesMcpSchema(schema.items, v, depth + 1));
  }
  if (isObject(value)) {
    const properties = schema.properties ?? {};
    if (!isObject(properties)) return false;
    if (schema.required !== undefined && (!Array.isArray(schema.required) ||
        !schema.required.every(key => typeof key === "string" && Object.hasOwn(value, key)))) return false;
    for (const [key, v] of Object.entries(value)) {
      const rule = Object.hasOwn(properties, key) ? properties[key] : schema.additionalProperties;
      if (rule !== undefined && !matchesMcpSchema(rule, v, depth + 1)) return false;
    }
  }
  return true;
}
