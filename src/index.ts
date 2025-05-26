#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import axios, { AxiosInstance } from 'axios';

// Environment variable for the API gateway URL
const OMS_API_GATEWAY_URL = process.env.OMS_API_GATEWAY_URL || 'http://localhost:3000'; // Default if not set

// In-memory store for the auth token (for simplicity in this example)
// In a production server, consider more secure storage or session management if needed.
let authToken: string | null = null;

interface LoginArgs {
  email?: string;
  password?: string;
}
const isValidLoginArgs = (args: any): args is LoginArgs =>
  typeof args === 'object' &&
  args !== null &&
  (args.email === undefined || typeof args.email === 'string') &&
  (args.password === undefined || typeof args.password === 'string');


interface PlaceOrderArgs {
  addressId: number;
  orderItems: { productId: string; quantity: number; price: number }[];
}
const isValidPlaceOrderArgs = (args: any): args is PlaceOrderArgs =>
  typeof args === 'object' &&
  args !== null &&
  typeof args.addressId === 'number' &&
  Array.isArray(args.orderItems) &&
  args.orderItems.every(
    (item: any) =>
      typeof item === 'object' &&
      item !== null &&
      typeof item.productId === 'string' &&
      typeof item.quantity === 'number' &&
      typeof item.price === 'number' // Assuming price is provided for order placement
  );

class OmsMcpServer {
  private server: Server;
  private apiClient: AxiosInstance;

  constructor() {
    this.server = new Server(
      {
        name: 'oms-mcp-server',
        version: '0.1.0',
        description: 'MCP Server for interacting with the Order Management System',
      },
      {
        capabilities: {
          resources: {}, // No resources defined for this example, focusing on tools
          tools: {},
        },
      }
    );

    this.apiClient = axios.create({
      baseURL: OMS_API_GATEWAY_URL,
    });

    this.setupToolHandlers();

    this.server.onerror = (error) => console.error('[OMS MCP Error]', error);
    process.on('SIGINT', async () => {
      await this.server.close();
      process.exit(0);
    });
  }

  private getAuthenticatedApiClient(): AxiosInstance {
    if (!authToken) {
      throw new McpError(
        ErrorCode.InvalidRequest, // Changed from PermissionDenied
        'User not logged in or session expired. Please use the login_user tool first.'
      );
    }
    return axios.create({
      baseURL: OMS_API_GATEWAY_URL,
      headers: {
        Authorization: `Bearer ${authToken}`,
      },
    });
  }

  private setupToolHandlers() {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: 'login_user',
          description: 'Logs in a user to the OMS system.',
          inputSchema: {
            type: 'object',
            properties: {
              email: { type: 'string', description: 'User email' },
              password: { type: 'string', description: 'User password' },
            },
            required: ['email', 'password'],
          },
        },
        {
          name: 'fetch_products',
          description: 'Fetches a list of products from the OMS. Requires prior login.',
          inputSchema: { type: 'object', properties: {} }, // No specific input for fetching all products
        },
        {
          name: 'place_order',
          description: 'Places an order for specified products. Requires prior login.',
          inputSchema: {
            type: 'object',
            properties: {
              addressId: { type: 'number', description: 'The ID of the address for delivery.' },
              orderItems: {
                type: 'array',
                description: 'List of items to order.',
                items: {
                  type: 'object',
                  properties: {
                    productId: { type: 'string', description: 'ID of the product.' },
                    quantity: { type: 'number', description: 'Quantity of the product.' },
                    price: { type: 'number', description: 'Price of the product at the time of order.' },
                  },
                  required: ['productId', 'quantity', 'price'],
                },
              },
            },
            required: ['addressId', 'orderItems'],
          },
        },
      ],
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      try {
        switch (request.params.name) {
          case 'login_user':
            if (!isValidLoginArgs(request.params.arguments)) {
              throw new McpError(ErrorCode.InvalidParams, 'Invalid login arguments');
            }
            const loginArgs = request.params.arguments;
            try {
              // Path to login endpoint, e.g., /auth/login
              // The response structure from your auth service needs to be known.
              // Assuming it returns { data: { accessToken: "..." } }
              const response = await this.apiClient.post('/auth/login', {
                email: loginArgs.email,
                password: loginArgs.password,
              });
              if (response.data && response.data.data && response.data.data.accessToken) {
                authToken = response.data.data.accessToken;
                return { content: [{ type: 'text', text: 'Login successful. Token stored.' }] };
              } else {
                throw new Error('Login failed: accessToken not found in response.');
              }
            } catch (error: any) {
              const errorMessage = error.response?.data?.message || error.message || 'Login request failed';
              throw new McpError(ErrorCode.InternalError, `Login failed: ${errorMessage}`);
            }

          case 'fetch_products':
            const authedClientForProducts = this.getAuthenticatedApiClient();
            try {
              // Path to fetch products, e.g., /products
              const response = await authedClientForProducts.get('/products');
              return { content: [{ type: 'application/json', text: JSON.stringify(response.data, null, 2) }] };
            } catch (error: any) {
              const errorMessage = error.response?.data?.message || error.message || 'Failed to fetch products';
              throw new McpError(ErrorCode.InternalError, `Fetch products failed: ${errorMessage}`);
            }

          case 'place_order':
            if (!isValidPlaceOrderArgs(request.params.arguments)) {
              throw new McpError(ErrorCode.InvalidParams, 'Invalid place_order arguments');
            }
            const orderArgs = request.params.arguments;
            const authedClientForOrder = this.getAuthenticatedApiClient();
            try {
              // Path to place order, e.g., /orders
              const response = await authedClientForOrder.post('/orders', {
                addressId: orderArgs.addressId,
                orderItems: orderArgs.orderItems,
              });
              return { content: [{ type: 'application/json', text: JSON.stringify(response.data, null, 2) }] };
            } catch (error: any) {
              const errorMessage = error.response?.data?.message || error.message || 'Failed to place order';
              throw new McpError(ErrorCode.InternalError, `Place order failed: ${errorMessage}`);
            }

          default:
            throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${request.params.name}`);
        }
      } catch (error) {
        if (error instanceof McpError) throw error;
        console.error("Unhandled error in CallTool:", error);
        const errorMessage = error instanceof Error ? error.message : String(error);
        throw new McpError(ErrorCode.InternalError, `An unexpected error occurred: ${errorMessage}`);
      }
    });
  }

  async run() {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    console.error('OMS MCP server running on stdio. API Gateway URL:', OMS_API_GATEWAY_URL);
  }
}

const server = new OmsMcpServer();
server.run().catch(console.error);
