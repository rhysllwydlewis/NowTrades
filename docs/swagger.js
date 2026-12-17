/**
 * NowTrades API Documentation
 * OpenAPI 3.0 Specification
 */

const path = require('node:path');
const swaggerJsdoc = require('swagger-jsdoc');
const { version } = require('../package.json');

const options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'NowTrades API',
      version,
      description:
        'Reference for documented NowTrades account and trade discovery endpoints. Some field names retain their original API spelling for compatibility.',
      contact: {
        name: 'NowTrades',
        url: 'https://nowtrades.com/contact',
      },
      license: {
        name: 'MIT',
        url: 'https://opensource.org/licenses/MIT',
      },
    },
    // Resolve API calls against the host that actually serves the documentation.
    servers: [{ url: '/', description: 'Current NowTrades host' }],
    components: {
      securitySchemes: {
        cookieAuth: {
          type: 'apiKey',
          in: 'cookie',
          name: 'token',
          description: 'JWT token stored in HTTP-only cookie',
        },
      },
      schemas: {
        User: {
          type: 'object',
          properties: {
            id: { type: 'string', example: 'usr_abc123' },
            name: { type: 'string', example: 'John Doe' },
            email: { type: 'string', format: 'email', example: 'john@example.com' },
            role: { type: 'string', enum: ['customer', 'supplier', 'admin'], example: 'customer' },
            verified: { type: 'boolean', example: true },
            isPro: { type: 'boolean', example: false },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        Supplier: {
          type: 'object',
          properties: {
            id: { type: 'string', example: 'sup_xyz789' },
            name: { type: 'string', example: 'Example Plumbing Services' },
            category: { type: 'string', example: 'Plumbing' },
            location: { type: 'string', example: 'Cardiff' },
            price_display: { type: 'string', example: 'From £95' },
            description_short: { type: 'string', example: 'Domestic plumbing and repairs' },
            description_long: { type: 'string', example: 'Leak repairs and bathroom plumbing' },
            amenities: {
              type: 'array',
              items: { type: 'string' },
              description: 'Legacy amenity labels, if present',
            },
            maxGuests: {
              type: 'integer',
              description: 'Legacy compatibility field, not used for trade capacity',
            },
            averageRating: { type: 'number', format: 'float', example: 4.5 },
            reviewCount: { type: 'integer', example: 25 },
            approved: { type: 'boolean', example: true },
            isPro: { type: 'boolean', example: true },
            verified: { type: 'boolean', example: true },
            photosGallery: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  url: { type: 'string', format: 'uri' },
                  thumbnail: { type: 'string', format: 'uri' },
                  approved: { type: 'boolean' },
                  uploadedAt: { type: 'integer' },
                },
              },
            },
          },
        },
        Review: {
          type: 'object',
          properties: {
            id: { type: 'string', example: 'rev_abc123' },
            supplierId: { type: 'string', example: 'sup_xyz789' },
            userId: { type: 'string', example: 'usr_abc123' },
            userName: { type: 'string', example: 'John Doe' },
            rating: { type: 'integer', minimum: 1, maximum: 5, example: 5 },
            comment: { type: 'string', example: 'Excellent service!' },
            eventType: {
              type: 'string',
              description: 'Project type (legacy field name)',
              example: 'Bathroom renovation',
            },
            eventDate: {
              type: 'string',
              format: 'date',
              description: 'Project date (legacy field name)',
              example: '2027-06-15',
            },
            approved: { type: 'boolean', example: true },
            verified: { type: 'boolean', example: true },
            helpful: { type: 'integer', example: 10 },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        Package: {
          type: 'object',
          properties: {
            id: { type: 'string', example: 'pkg_abc123' },
            supplierId: { type: 'string', example: 'sup_xyz789' },
            title: { type: 'string', example: 'Bathroom plumbing package' },
            description: {
              type: 'string',
              example: 'First and second fix plumbing for one bathroom',
            },
            price: { type: 'string', example: '£2,500' },
            price_display: {
              type: 'string',
              example: '£2,500',
              description:
                'The price as shown (free text, up to 60 characters). Holds the same text as price once saved; readers use price_display first, then price.',
            },
            image: { type: 'string', format: 'uri' },
            approved: { type: 'boolean', example: true },
            featured: { type: 'boolean', example: false },
            gallery: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  url: { type: 'string', format: 'uri' },
                  thumbnail: { type: 'string', format: 'uri' },
                  approved: { type: 'boolean' },
                },
              },
            },
          },
        },
        Error: {
          type: 'object',
          properties: {
            error: { type: 'string', example: 'Error message' },
            details: { type: 'string', example: 'Detailed error information' },
          },
        },
        Success: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: true },
            message: { type: 'string', example: 'Operation completed successfully' },
          },
        },
      },
    },
    tags: [
      { name: 'Authentication', description: 'User authentication and registration' },
      { name: 'Search', description: 'Advanced search and filtering' },
      { name: 'Discovery', description: 'Trending, new, and recommended content' },
      { name: 'Reviews', description: 'Trade business reviews and ratings' },
      { name: 'Photos', description: 'Photo upload and management' },
      { name: 'Suppliers', description: 'Trade business management' },
      { name: 'Packages', description: 'Trade service package management' },
      { name: 'Admin', description: 'Admin-only endpoints' },
      { name: 'User', description: 'User profile and preferences' },
    ],
  },
  apis: ['server.js', 'routes/*.js', 'docs/*.js'].map(file => path.resolve(__dirname, '..', file)),
};

const swaggerSpec = swaggerJsdoc(options);

module.exports = swaggerSpec;
