
import swaggerJsdoc from 'swagger-jsdoc';

export const swaggerSpec = swaggerJsdoc({
  definition: {
    openapi: '3.0.3',

    info: {
      title: 'Social Intelligence OS (SIO) API',
      version: '1.0.0',
      description:
        'Production REST API for multi-platform authorised social listening, AI intelligence, human review workflows, and consent-based awareness campaigns.',
    },

    servers: [
      {
        url: process.env.API_URL || 'http://localhost:4000',
        description: 'API Server',
      },
    ],

    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
    },

    security: [{ bearerAuth: [] }],

    paths: {
      '/api/health': {
        get: {
          summary: 'Health check',
          security: [],
          responses: {
            '200': { description: 'Service health status' },
          },
        },
      },

      '/api/auth/register': {
        post: {
          summary: 'Register a new organisation and admin user',
          security: [],

          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: [
                    'email',
                    'password',
                    'fullName',
                    'organisationName',
                  ],
                  properties: {
                    email: {
                      type: 'string',
                      format: 'email',
                      example: 'admin@example.com',
                    },
                    password: {
                      type: 'string',
                      format: 'password',
                      minLength: 8,
                      example: 'StrongUniquePassword123!',
                    },
                    fullName: {
                      type: 'string',
                      example: 'Admin User',
                    },
                    organisationName: {
                      type: 'string',
                      example: 'My Organisation',
                    },
                  },
                },
              },
            },
          },

          responses: {
            '201': {
              description: 'User registered',
            },
            '422': {
              description: 'Request validation failed',
            },
            '409': {
              description: 'Account already exists',
            },
          },
        },
      },

      '/api/auth/login': {
        post: {
          summary: 'Authenticate and obtain JWT session token',
          security: [],
          responses: {
            '200': { description: 'Authenticated' },
          },
        },
      },

      '/api/auth/logout': {
        post: {
          summary: 'Clear session cookie',
          responses: {
            '200': { description: 'Logged out' },
          },
        },
      },

      '/api/platforms': {
        get: {
          summary: 'List browser-session platform connections and health states',
          responses: {
            '200': { description: 'List of connectors' },
          },
        },
      },

      '/api/platforms/{platform}/connect': {
        post: {
          summary: 'Open controlled Playwright browser to official login page for manual authentication',
          responses: {
            '200': { description: 'Browser window launched' },
          },
        },
      },

      '/api/platforms/{platform}/open': {
        post: {
          summary: 'Open official platform website with restored encrypted company session',
          responses: {
            '200': { description: 'Browser window launched' },
          },
        },
      },

      '/api/platforms/{platform}/verify': {
        post: {
          summary: 'Verify browser login status, session health, and data collection capability',
          responses: {
            '200': { description: 'Verification report' },
          },
        },
      },

      '/api/platforms/status': {
        get: {
          summary: 'Get browser-session statuses across all four platform connectors',
          responses: {
            '200': { description: 'Platform statuses' },
          },
        },
      },

      '/api/tasks': {
        get: {
          summary: 'List monitoring tasks',
          responses: {
            '200': { description: 'Tasks' },
          },
        },
        post: {
          summary: 'Create monitoring task',
          responses: {
            '201': { description: 'Task created' },
          },
        },
      },

      '/api/content': {
        get: {
          summary: 'List discovered content',
          responses: {
            '200': { description: 'Discovered content items' },
          },
        },
      },

      '/api/content/search': {
        get: {
          summary: 'Search discovered content with filters',
          responses: {
            '200': { description: 'Filtered results' },
          },
        },
      },

      '/api/ai/analyze': {
        post: {
          summary: 'Queue or execute AI analysis on content items',
          responses: {
            '200': { description: 'Analysis results' },
          },
        },
      },

      '/api/ai/insights': {
        get: {
          summary: 'Retrieve aggregate AI insights, FAQs, and content gaps',
          responses: {
            '200': { description: 'AI insights' },
          },
        },
      },

      '/api/ai/topics': {
        get: {
          summary: 'List AI-discovered topics and clusters',
          responses: {
            '200': { description: 'Topics and clusters' },
          },
        },
      },

      '/api/reviews': {
        get: {
          summary: 'List human review queue items',
          responses: {
            '200': { description: 'Review queue' },
          },
        },
      },

      '/api/reviews/{id}/approve': {
        post: {
          summary: 'Approve a review item with audit log',
          responses: {
            '200': { description: 'Approved' },
          },
        },
      },

      '/api/reviews/{id}/reject': {
        post: {
          summary: 'Reject a review item with audit log',
          responses: {
            '200': { description: 'Rejected' },
          },
        },
      },

      '/api/campaigns': {
        get: {
          summary: 'List educational awareness campaigns',
          responses: {
            '200': { description: 'Campaigns' },
          },
        },
        post: {
          summary: 'Create an awareness campaign and landing page',
          responses: {
            '201': { description: 'Created' },
          },
        },
      },

      '/api/analytics/overview': {
        get: {
          summary: 'Aggregate overview metrics from PostgreSQL',
          responses: {
            '200': { description: 'Overview stats' },
          },
        },
      },

      '/api/analytics/platforms': {
        get: {
          summary: 'Platform-wise discovery analytics',
          responses: {
            '200': { description: 'Platform breakdown' },
          },
        },
      },

      '/api/analytics/topics': {
        get: {
          summary: 'Topic distribution and sentiment trends',
          responses: {
            '200': { description: 'Topic analytics' },
          },
        },
      },
    },
  },

  apis: [],
});
