// JSON Schema for Gemini's generationConfig.responseJsonSchema: constrained decoding makes the model
// emit the brief's section 04 shape instead of only being asked to. Every field is required so the
// model writes null / [] for missing information rather than dropping the key; nullables use JSON
// Schema type arrays. The frontend's Zod schema stays the source of truth and still validates.

const NULLABLE_STRING = { type: ['string', 'null'] } as const;

export const DOCUMENT_TYPES = ['faktura', 'umowa', 'oferta', 'raport', 'inne'] as const;

const stringList = { type: 'array', items: { type: 'string' } } as const;

export const RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    document: {
      type: 'object',
      properties: {
        fileName: NULLABLE_STRING,
        pages: { type: ['integer', 'null'] },
        language: { ...NULLABLE_STRING, description: 'ISO 639-1 code, e.g. "pl"' },
        type: { type: 'string', enum: DOCUMENT_TYPES },
        title: NULLABLE_STRING,
        date: { ...NULLABLE_STRING, description: 'YYYY-MM-DD' },
      },
      required: ['fileName', 'pages', 'language', 'type', 'title', 'date'],
    },
    summary: { type: 'string' },
    keyPoints: { ...stringList, minItems: 3, maxItems: 7 },
    entities: {
      type: 'object',
      properties: { organizations: stringList, people: stringList },
      required: ['organizations', 'people'],
    },
    amounts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          value: { type: 'number' },
          currency: { ...NULLABLE_STRING, description: 'ISO 4217 code, e.g. "PLN"' },
          context: { type: 'string' },
        },
        required: ['value', 'currency', 'context'],
      },
    },
    dates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'YYYY-MM-DD' },
          context: { type: 'string' },
        },
        required: ['date', 'context'],
      },
    },
    keywords: stringList,
  },
  required: ['document', 'summary', 'keyPoints', 'entities', 'amounts', 'dates', 'keywords'],
} as const;
