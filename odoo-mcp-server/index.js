#!/usr/bin/env node

/**
 * Odoo MCP Server - Node.js Implementation
 * Interact with Odoo ERP through Claude using MCP
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import xmlrpc from "xmlrpc";

// Odoo configuration from environment variables
const ODOO_URL = process.env.ODOO_URL || "http://localhost";
const ODOO_PORT = process.env.ODOO_PORT || "8069";
const ODOO_DB = process.env.ODOO_DB || "odoo";
const ODOO_USERNAME = process.env.ODOO_USERNAME || "admin@example.com";
const ODOO_PASSWORD = process.env.ODOO_PASSWORD || "admin123";

class OdooClient {
  constructor(url, port, db, username, password) {
    this.url = url;
    this.port = port;
    this.db = db;
    this.username = username;
    this.password = password;
    this.uid = null;
    this.commonClient = null;
    this.objectClient = null;
  }

  async connect() {
    return new Promise((resolve, reject) => {
      try {
        this.commonClient = xmlrpc.createClient({
          host: this.url.replace(/^https?:\/\//, ""),
          port: this.port,
          path: "/xmlrpc/2/common",
        });

        this.objectClient = xmlrpc.createClient({
          host: this.url.replace(/^https?:\/\//, ""),
          port: this.port,
          path: "/xmlrpc/2/object",
        });

        this.commonClient.methodCall(
          "authenticate",
          [this.db, this.username, this.password, {}],
          (error, uid) => {
            if (error) {
              reject(new Error(`Authentication failed: ${error.message}`));
            } else if (!uid) {
              reject(new Error("Authentication failed: Invalid credentials"));
            } else {
              this.uid = uid;
              resolve(uid);
            }
          }
        );
      } catch (error) {
        reject(new Error(`Connection failed: ${error.message}`));
      }
    });
  }

  async executeKw(model, method, args = [], kwargs = {}) {
    return new Promise((resolve, reject) => {
      this.objectClient.methodCall(
        "execute_kw",
        [this.db, this.uid, this.password, model, method, args, kwargs],
        (error, result) => {
          if (error) {
            reject(new Error(`Odoo API error: ${error.message}`));
          } else {
            resolve(result);
          }
        }
      );
    });
  }

  async searchRead(model, domain = [], fields = [], limit = 100) {
    return this.executeKw(model, "search_read", [domain], {
      fields,
      limit,
    });
  }

  async create(model, values) {
    return this.executeKw(model, "create", [values]);
  }

  async write(model, recordIds, values) {
    return this.executeKw(model, "write", [recordIds, values]);
  }

  async unlink(model, recordIds) {
    return this.executeKw(model, "unlink", [recordIds]);
  }

  async searchCount(model, domain = []) {
    return this.executeKw(model, "search_count", [domain]);
  }

  async fieldsGet(model) {
    return this.executeKw(model, "fields_get", [], {
      attributes: ["string", "type", "required", "help"],
    });
  }

  async getVersion() {
    return new Promise((resolve, reject) => {
      this.commonClient.methodCall("version", [], (error, version) => {
        if (error) {
          reject(error);
        } else {
          resolve(version);
        }
      });
    });
  }
}

// Initialize Odoo client
const odooClient = new OdooClient(
  ODOO_URL,
  ODOO_PORT,
  ODOO_DB,
  ODOO_USERNAME,
  ODOO_PASSWORD
);

// Create MCP server
const server = new Server(
  {
    name: "odoo-mcp-server",
    version: "1.0.0",
  },
  {
    capabilities: {
      resources: {},
      tools: {},
    },
  }
);

// List available resources
server.setRequestHandler(ListResourcesRequestSchema, async () => {
  return {
    resources: [
      {
        uri: "odoo://models",
        name: "Odoo Models",
        mimeType: "application/json",
        description: "List of commonly used Odoo models",
      },
      {
        uri: "odoo://info",
        name: "Odoo Server Info",
        mimeType: "application/json",
        description: "Information about the connected Odoo instance",
      },
    ],
  };
});

// Read resource content
server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const { uri } = request.params;

  if (uri === "odoo://models") {
    const commonModels = [
      "res.partner",
      "sale.order",
      "purchase.order",
      "account.move",
      "product.product",
      "product.template",
      "stock.picking",
      "crm.lead",
      "project.project",
      "project.task",
      "hr.employee",
      "res.users",
    ];

    return {
      contents: [
        {
          uri,
          mimeType: "application/json",
          text: JSON.stringify({ models: commonModels }, null, 2),
        },
      ],
    };
  } else if (uri === "odoo://info") {
    try {
      const version = await odooClient.getVersion();
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                url: `${ODOO_URL}:${ODOO_PORT}`,
                database: ODOO_DB,
                version,
                authenticated: odooClient.uid !== null,
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (error) {
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify({ error: error.message }, null, 2),
          },
        ],
      };
    }
  }

  throw new Error(`Unknown resource: ${uri}`);
});

// List available tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "odoo_search_read",
        description:
          "Search and read records from any Odoo model. Returns matching records with specified fields.",
        inputSchema: {
          type: "object",
          properties: {
            model: {
              type: "string",
              description:
                "Odoo model name (e.g., 'res.partner', 'sale.order')",
            },
            domain: {
              type: "array",
              description:
                "Search domain in Odoo format (e.g., [['name', '=', 'John']]). Empty array for all records.",
              default: [],
            },
            fields: {
              type: "array",
              items: { type: "string" },
              description:
                "List of field names to retrieve. Empty for all fields.",
              default: [],
            },
            limit: {
              type: "number",
              description: "Maximum number of records to return",
              default: 100,
            },
          },
          required: ["model"],
        },
      },
      {
        name: "odoo_create",
        description: "Create a new record in any Odoo model",
        inputSchema: {
          type: "object",
          properties: {
            model: {
              type: "string",
              description: "Odoo model name",
            },
            values: {
              type: "object",
              description:
                "Dictionary of field names and values for the new record",
            },
          },
          required: ["model", "values"],
        },
      },
      {
        name: "odoo_write",
        description: "Update existing records in Odoo",
        inputSchema: {
          type: "object",
          properties: {
            model: {
              type: "string",
              description: "Odoo model name",
            },
            record_ids: {
              type: "array",
              items: { type: "number" },
              description: "Array of record IDs to update",
            },
            values: {
              type: "object",
              description: "Dictionary of field names and new values",
            },
          },
          required: ["model", "record_ids", "values"],
        },
      },
      {
        name: "odoo_delete",
        description: "Delete records from Odoo",
        inputSchema: {
          type: "object",
          properties: {
            model: {
              type: "string",
              description: "Odoo model name",
            },
            record_ids: {
              type: "array",
              items: { type: "number" },
              description: "Array of record IDs to delete",
            },
          },
          required: ["model", "record_ids"],
        },
      },
      {
        name: "odoo_count",
        description: "Count records matching a search domain",
        inputSchema: {
          type: "object",
          properties: {
            model: {
              type: "string",
              description: "Odoo model name",
            },
            domain: {
              type: "array",
              description: "Search domain in Odoo format",
              default: [],
            },
          },
          required: ["model"],
        },
      },
      {
        name: "odoo_get_fields",
        description: "Get field definitions and metadata for an Odoo model",
        inputSchema: {
          type: "object",
          properties: {
            model: {
              type: "string",
              description: "Odoo model name",
            },
          },
          required: ["model"],
        },
      },
    ],
  };
});

// Handle tool calls
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case "odoo_search_read": {
        const { model, domain = [], fields = [], limit = 100 } = args;
        const records = await odooClient.searchRead(
          model,
          domain,
          fields,
          limit
        );

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: true,
                  model,
                  count: records.length,
                  records,
                },
                null,
                2
              ),
            },
          ],
        };
      }

      case "odoo_create": {
        const { model, values } = args;
        const recordId = await odooClient.create(model, values);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: true,
                  model,
                  record_id: recordId,
                  message: `Created record with ID ${recordId}`,
                },
                null,
                2
              ),
            },
          ],
        };
      }

      case "odoo_write": {
        const { model, record_ids, values } = args;
        const result = await odooClient.write(model, record_ids, values);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: result,
                  model,
                  updated_ids: record_ids,
                  message: `Updated ${record_ids.length} record(s)`,
                },
                null,
                2
              ),
            },
          ],
        };
      }

      case "odoo_delete": {
        const { model, record_ids } = args;
        const result = await odooClient.unlink(model, record_ids);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: result,
                  model,
                  deleted_ids: record_ids,
                  message: `Deleted ${record_ids.length} record(s)`,
                },
                null,
                2
              ),
            },
          ],
        };
      }

      case "odoo_count": {
        const { model, domain = [] } = args;
        const count = await odooClient.searchCount(model, domain);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: true,
                  model,
                  count,
                },
                null,
                2
              ),
            },
          ],
        };
      }

      case "odoo_get_fields": {
        const { model } = args;
        const fields = await odooClient.fieldsGet(model);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: true,
                  model,
                  fields,
                },
                null,
                2
              ),
            },
          ],
        };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              success: false,
              error: error.message,
            },
            null,
            2
          ),
        },
      ],
      isError: true,
    };
  }
});

// Start the server
async function main() {
  try {
    // Connect to Odoo
    await odooClient.connect();
    console.error(`Connected to Odoo at ${ODOO_URL}:${ODOO_PORT}`);

    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("Odoo MCP Server running on stdio");
  } catch (error) {
    console.error("Failed to start server:", error);
    process.exit(1);
  }
}

main();
